package chat

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// videoWords are the words that turn a chat to video, whose prompting guide it then carries.
var videoWords = regexp.MustCompile(`(?i)v[ií]d[eé]o|animat|footage|\bclip`)

// aboutVideo reports whether a chat has turned to video, in the person's words, its instructions or
// a call made in it. It stays so, which keeps the start of the prompt the same.
func aboutVideo(c wire.Conversation, records []wire.Message) bool {
	return videoWords.MatchString(c.Instructions) || slices.ContainsFunc(records, func(m wire.Message) bool {
		return m.Role == "user" && videoWords.MatchString(m.Content) || slices.ContainsFunc(m.Calls, func(call radiance.ChatCall) bool {
			return call.Function.Name == "animate" || strings.Contains(call.Function.Arguments, `"video"`)
		})
	})
}

// A lookup's result from before the previous turn is cut to keptLookup characters once it is
// longer than longLookup.
const (
	keptLookup = 1000
	longLookup = 2000
)

// trim is records as the model is sent them: a generation call's result without the prompts its
// call already gives, and long lookups from before the previous turn cut short. Each message
// reads the same all through a turn, so its steps share a cached start.
func trim(records []wire.Message, mutates func(tool string) bool) []radiance.ChatMessage {
	out := make([]radiance.ChatMessage, len(records))
	previous, asked := 0, 0
	for i, m := range records {
		out[i] = m.ChatMessage
		if m.Role == "user" && m.ID != 0 {
			previous, asked = asked, i
		}
	}
	made := map[string]radiance.ChatFunction{}
	for i, m := range records {
		for _, call := range m.Calls {
			made[call.ID] = call.Function
		}
		if m.Role != "tool" {
			continue
		}
		call := made[m.ToolCallID]
		switch {
		case calls.Rerunnable[call.Name]:
			out[i].Content = withoutPrompts(m.Content, generatePrompts(call.Arguments))
		// Taste holds for the rest of a chat once read.
		case i < previous && len(m.Content) > longLookup && call.Name != "taste" && !mutates(call.Name):
			out[i].Content = radiance.Truncate(m.Content, keptLookup) + "… (cut short; call " + call.Name + " again for the rest)"
		}
	}
	return out
}

// queuedBeforeCut are the prompts that generate calls cut short since the person's latest message
// had queued by then.
func queuedBeforeCut(records []wire.Message) []string {
	from := 0
	for i, m := range records {
		if m.Role == "user" && m.ID != 0 {
			from = i
		}
	}
	var out []string
	for _, m := range records[from:] {
		var result struct {
			Unfinished string
			Queued     []string
		}
		if m.Role != "tool" || !strings.Contains(m.Content, `"unfinished"`) || json.Unmarshal([]byte(m.Content), &result) != nil {
			continue
		}
		out = append(out, result.Queued...)
	}
	return out
}

// withoutPrompts is a generation call's result with each prompt it repeats left out: one the call
// gave as it stands, or one an earlier job shows.
func withoutPrompts(result string, given []string) string {
	var fields map[string]json.RawMessage
	var jobs []map[string]json.RawMessage
	if json.Unmarshal([]byte(result), &fields) != nil || json.Unmarshal(fields["jobs"], &jobs) != nil {
		return result
	}
	given = slices.Clone(given)
	for _, job := range jobs {
		var prompt string
		if json.Unmarshal(job["prompt"], &prompt) != nil || prompt == "" {
			continue
		}
		if slices.Contains(given, prompt) {
			delete(job, "prompt")
		} else {
			given = append(given, prompt)
		}
	}
	fields["jobs"], _ = json.Marshal(jobs)
	out, _ := json.Marshal(fields)
	return string(out)
}

// contextRoom is the token budget left for prompt+history after reserving room for the reply.
func contextRoom(limit int) int {
	return limit - min(limit/4, 8192)
}

// fit returns where in messages, oldest first, a turn should start so they fit a model's context
// of limit tokens with room left for the reply. It drops whole turns, from a saved user message,
// oldest first, and always keeps the newest; a limit of 0 (unknown) keeps all. count returns the
// prompt's tokens when it starts at an index; a prompt Radiance refuses as too long doesn't fit.
func fit(messages []wire.Message, limit int, count func(start int) (int, error)) (int, error) {
	if limit <= 0 {
		return 0, nil
	}
	var cuts []int
	for i, m := range messages {
		if m.Role == "user" && m.ID != 0 {
			cuts = append(cuts, i)
		}
	}
	if len(cuts) == 0 {
		return 0, nil
	}
	// The reply runs uncapped, so a quarter of the context, up to 8,192 tokens, stays free for it.
	room := contextRoom(limit)
	// Most conversations fit whole; probing the start first avoids log2(turns) round trips.
	fits := func(start int) (bool, error) {
		tokens, err := count(start)
		if refused, ok := errors.AsType[*radiance.HTTPError](err); err != nil && (!ok || refused.Status != http.StatusBadRequest) {
			return false, err
		}
		return err == nil && tokens <= room, nil
	}
	if len(cuts) == 1 {
		if _, err := fits(cuts[0]); err != nil {
			return 0, err
		}
		return cuts[0], nil
	}
	if ok, err := fits(cuts[0]); err != nil || ok {
		return cuts[0], err
	}
	// Later starts send fewer tokens, so the earliest that fits is found by halving.
	low, high := 1, len(cuts)-1
	for low < high {
		middle := (low + high) / 2
		ok, err := fits(cuts[middle])
		if err != nil {
			return 0, err
		}
		if ok {
			high = middle
		} else {
			low = middle + 1
		}
	}
	return cuts[low], nil
}

// estimateTokens guesses a prompt's tokens as a quarter of its characters, for a cloud model,
// whose gateway doesn't count them, with imageTokens for each image and a file as its bytes.
func estimateTokens(messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	raw, err := json.Marshal(struct {
		Messages []radiance.ChatMessage
		Tools    []radiance.ChatTool
	}{messages, tools})
	tokens := len(raw) / 4
	for _, m := range messages {
		tokens += len(m.Images) * imageTokens
		for _, f := range m.Files {
			tokens += len(f.Data) / 4
		}
	}
	return tokens, err
}

// imageTokens is about what a vision model spends reading a detailed image.
const imageTokens = 1500
