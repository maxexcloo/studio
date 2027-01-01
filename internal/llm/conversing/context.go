package conversing

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// AboutVideo reports whether a chat has turned to video by what was done in it: a call that made a clip, as
// generates tells which tools may, or one of a storyboard. It stays so, which keeps the start of the prompt the same.
func AboutVideo(records []Message, generates func(tool string) bool) bool {
	making := map[string]bool{}
	for _, m := range records {
		for _, call := range m.Calls {
			if call.Function.Name == "storyboard" {
				return true
			}
			making[call.ID] = generates(call.Function.Name)
		}
		if m.Role != "tool" || !making[m.ToolCallID] {
			continue
		}
		var result struct{ Jobs []struct{ Kind string } }
		if json.Unmarshal([]byte(m.Content), &result) == nil && slices.ContainsFunc(result.Jobs, func(job struct{ Kind string }) bool { return job.Kind == "video" }) {
			return true
		}
	}
	return false
}

// Calls tells of the tools a thread's messages called what a reply's model is sent of them.
type Calls struct {
	// Generates and Mutates tell which tools do.
	Generates, Mutates func(tool string) bool
	// Whole is a call as the model reads it, given its result, and Prompts are those a generation call's arguments give.
	Whole   func(call radiance.ChatFunction, result string) radiance.ChatFunction
	Prompts func(arguments string) []string
}

// Trim is records as the model is sent them at level: a generation call's result without the prompts
// its call already gives, turns before the previous one cut as the level says, and a call from when
// Chat left scenes to other writers as though it gave their prompts (Calls.Whole), so it isn't copied. A
// message left out has no role. Each reads the same all through a turn, so its steps share a cached
// start.
func Trim(records []Message, level Level, calls Calls) []radiance.ChatMessage {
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
			call.Function = calls.Whole(call.Function, results[call.ID])
			out[i].Calls[n], made[call.ID] = call, call.Function
		}
		if m.Role != "tool" {
			continue
		}
		call := made[m.ToolCallID]
		long := i < previous && len(m.Content) > longResult
		switch {
		case calls.Generates(call.Name):
			out[i].Content = withoutPrompts(m.Content, calls.Prompts(call.Arguments))
		// Taste holds for the rest of a chat once read.
		case call.Name == "taste":
		case long && level >= Lookups && !calls.Mutates(call.Name):
			out[i].Content = shortened(m.Content, call.Name)
		case long && level >= Results:
			out[i].Content = shortened(m.Content, "")
		}
	}
	return out
}

// wordsOnly is a message without calls, results and pictures: the person's words whole, and the
// start of a reply.
func wordsOnly(m Message) radiance.ChatMessage {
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
