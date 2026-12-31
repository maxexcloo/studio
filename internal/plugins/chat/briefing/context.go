package briefing

import (
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// videoWords are the words that turn a chat to video, whose prompting guide it then carries.
var videoWords = regexp.MustCompile(`(?i)v[ií]d[eé]o|animat|footage|\bclip`)

// AboutVideo reports whether a chat has turned to video, in the person's words, its instructions or
// a call made in it. It stays so, which keeps the start of the prompt the same.
func AboutVideo(c wire.Conversation, records []wire.Message) bool {
	return videoWords.MatchString(c.Instructions) || slices.ContainsFunc(records, func(m wire.Message) bool {
		return m.Role == "user" && videoWords.MatchString(m.Content) || slices.ContainsFunc(m.Calls, func(call radiance.ChatCall) bool {
			return call.Function.Name == "animate" || strings.Contains(call.Function.Arguments, `"video"`)
		})
	})
}

// Trim is records as the model is sent them at level: a generation call's result without the prompts
// its call already gives, turns before the previous one cut as the level says, and a call from when
// Chat left scenes to other writers as though it gave their prompts (whole), so it isn't copied. A
// message left out has no role. Each reads the same all through a turn, so its steps share a cached
// start. generates and mutates tell which tools do.
func Trim(records []wire.Message, level Level, generates, mutates func(tool string) bool) []radiance.ChatMessage {
	out := make([]radiance.ChatMessage, len(records))
	previous, asked := 0, 0
	results := map[string]string{}
	for i, m := range records {
		if m.Role == "tool" {
			results[m.ToolCallID] = m.Content
		}
		out[i] = m.ChatMessage
		if m.Role == "user" && m.ID != 0 {
			previous, asked = asked, i
		}
	}
	made := map[string]radiance.ChatFunction{}
	for i, m := range records {
		if level >= Words && i < previous {
			out[i] = wordsOnly(m)
			continue
		}
		out[i].Calls = slices.Clone(m.Calls)
		for n, call := range m.Calls {
			call.Function = whole(call.Function, results[call.ID])
			out[i].Calls[n], made[call.ID] = call, call.Function
		}
		if m.Role != "tool" {
			continue
		}
		call := made[m.ToolCallID]
		long := i < previous && len(m.Content) > longResult
		switch {
		case generates(call.Name):
			out[i].Content = withoutPrompts(m.Content, promptlist.Of(call.Arguments))
		// Taste holds for the rest of a chat once read.
		case call.Name == "taste":
		case long && level >= Lookups && !mutates(call.Name):
			out[i].Content = shortened(m.Content, call.Name)
		case long && level >= Results:
			out[i].Content = shortened(m.Content, "")
		}
	}
	return out
}

// wordsOnly is a message without calls, results and pictures: the person's words whole, and the
// start of a reply.
func wordsOnly(m wire.Message) radiance.ChatMessage {
	switch m.Role {
	case "user":
		// Unsaved, it only carries pictures a tool returned.
		if m.ID == 0 {
			return radiance.ChatMessage{}
		}
		out := m.ChatMessage
		out.Images = nil
		if len(m.Images) > 0 {
			ids := make([]string, len(m.Images))
			for i, id := range m.Images {
				ids[i] = strconv.FormatInt(id, 10)
			}
			out.Content += "\n(Sent with gallery items " + strings.Join(ids, ", ") + ", no longer shown here.)"
		}
		return out
	case "assistant":
		if text := strings.TrimSpace(m.Content); text != "" {
			short := wording.Truncate(text, keptReply)
			if short != text {
				short += "…"
			}
			return radiance.ChatMessage{Role: "assistant", Content: short}
		}
	}
	return radiance.ChatMessage{}
}

// whole is a generate call that asked for scenes with the prompts its result says were written for them,
// and any other call as it is.
func whole(call radiance.ChatFunction, result string) radiance.ChatFunction {
	var args map[string]json.RawMessage
	if call.Name != "generate" || json.Unmarshal([]byte(call.Arguments), &args) != nil || args["scenes"] == nil {
		return call
	}
	var made struct{ Jobs []struct{ Prompt string } }
	_ = json.Unmarshal([]byte(result), &made)
	var written []string
	for _, job := range made.Jobs {
		if job.Prompt != "" && !slices.Contains(written, job.Prompt) {
			written = append(written, job.Prompt)
		}
	}
	delete(args, "scenes")
	arguments, err := json.Marshal(args)
	if len(written) > 0 {
		arguments, err = promptlist.With(args, written)
	}
	if err == nil {
		call.Arguments = string(arguments)
	}
	return call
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

// EstimateTokens guesses a prompt's tokens as a quarter of its characters, for a cloud model,
// whose gateway doesn't count them, with imageTokens for each image and a file as its bytes.
func EstimateTokens(messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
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
