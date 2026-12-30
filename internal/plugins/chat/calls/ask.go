package calls

import (
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// AskTool shows the person one question with choices to press under it, and ends the reply until
// they answer. It belongs to the thread, so Chat offers it itself: an MCP client asks in its own
// words.
const AskTool = "ask"

var askDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: AskTool,
	Description: "Ask the person one question whose answer changes the result, with two to five choices they can press; they can also type. It ends your reply until they answer, so call it last and don't repeat the question in your text. Never ask what you can decide yourself.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"question":{"type":"string","description":"One short question."},"choices":{"type":"array","items":{"type":"string"},"description":"Two to five short answers, each a few words in the person's voice."}},"required":["question","choices"]}`)}}

// question checks an AskTool call: a question and two to five distinct short choices.
func question(raw string) (map[string]string, bool) {
	var args struct {
		Question string
		Choices  []string
	}
	if json.Unmarshal([]byte(raw), &args) != nil || strings.TrimSpace(args.Question) == "" || len(args.Choices) < 2 || len(args.Choices) > 5 {
		return map[string]string{"error": "Send one question and two to five choices"}, false
	}
	seen := map[string]bool{}
	for _, choice := range args.Choices {
		choice = strings.TrimSpace(choice)
		if choice == "" || len(choice) > 80 || seen[choice] {
			return map[string]string{"error": "Make each choice short, distinct and not empty"}, false
		}
		seen[choice] = true
	}
	return map[string]string{"asked": "The person sees the question and its choices, and answers in their next message."}, true
}
