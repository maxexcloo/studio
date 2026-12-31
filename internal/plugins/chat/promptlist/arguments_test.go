package promptlist

import (
	"testing"

	"github.com/maxexcloo/studio/internal/llm/conversing"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A call from when Chat left scenes to other writers reads as one that gave their prompts, which its result
// then leaves out; one that made nothing only loses the argument.
func TestTrimShowsNoCallForScenes(t *testing.T) {
	t.Parallel()
	generates := func(tool string) bool { return tool == "generate" }
	for _, c := range []struct{ arguments, result, called, heard string }{
		{`{"prompt":"Dogs","scenes":2,"title":"Dogs"}`, `{"jobs":[{"id":1,"prompt":"A beagle digs"},{"id":2,"prompt":"A terrier runs"},{"id":3,"prompt":"A terrier runs"}]}`,
			`{"prompts":["A beagle digs","A terrier runs"],"title":"Dogs"}`, `{"jobs":[{"id":1},{"id":2},{"id":3}]}`},
		{`{"prompt":"Dogs","scenes":2}`, `{"error":"No"}`, `{"prompt":"Dogs"}`, `{"error":"No"}`},
		{`{"prompts":["A heron"]}`, `{"jobs":[{"id":1,"prompt":"A heron"}]}`, `{"prompts":["A heron"]}`, `{"jobs":[{"id":1}]}`},
	} {
		calls := []radiance.ChatCall{{ID: "c", Function: radiance.ChatFunction{Name: "generate", Arguments: c.arguments}}}
		got := conversing.Trim([]conversing.Message{{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: calls}},
			{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: "c", Content: c.result}}}, conversing.Lookups, Calls(generates, generates))
		if called := got[0].Calls[0].Function.Arguments; called != c.called || got[1].Content != c.heard || calls[0].Function.Arguments != c.arguments {
			t.Errorf("%s read %s, then %s", c.arguments, called, got[1].Content)
		}
	}
}
