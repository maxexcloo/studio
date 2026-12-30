package calls

import (
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// planTool shows a request's steps as a list that ticks off as the reply works through them; the
// person stops the reply or sends a change into it as with any other.
const planTool = "plan"

var planDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: planTool,
	Description: "Show the steps of a request that takes three or more, before the first, then call it again with the same steps as each is done. Not for a request of one or two steps.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"steps":{"type":"array","items":{"type":"object","additionalProperties":false,"properties":{"step":{"type":"string","description":"A few words."},"done":{"type":"boolean"}},"required":["step","done"]}}},"required":["steps"]}`)}}

// planned checks a planTool call: two to twelve short steps.
func planned(raw string) map[string]string {
	var args struct {
		Steps []struct{ Step string }
	}
	if json.Unmarshal([]byte(raw), &args) != nil || len(args.Steps) < 2 || len(args.Steps) > 12 {
		return map[string]string{"error": "Send two to twelve steps"}
	}
	for _, step := range args.Steps {
		if s := strings.TrimSpace(step.Step); s == "" || len(s) > 120 {
			return map[string]string{"error": "Keep each step short and not empty"}
		}
	}
	return map[string]string{"shown": "The person sees the steps."}
}
