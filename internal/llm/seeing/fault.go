package seeing

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// Fault names a clear defect in an image, or a miss of its prompt, in one short line; it is empty where there is none.
func (r Reader) Fault(ctx context.Context, prompt, image string) (string, error) {
	input := []rune(prompt)
	summary, _ := json.Marshal(string(input[:min(4096, len(input))]))
	reply, err := r.look(ctx, "inspect", prompts.Lines("Look for a significant visual defect or mismatch with the generation prompt, and name it in one short line in Australian English; an empty string when there is no clear problem.",
		prompts.Data("the quoted prompt"), prompts.JSON(`{"issue": "<the problem, or empty>"}`), "Original generation prompt: "+string(summary)), image)
	if err != nil {
		return "", err
	}
	var outcome struct {
		Issue *string `json:"issue"`
	}
	if err := asking.ReplyJSON(reply, &outcome); err != nil {
		return "", err
	}
	if outcome.Issue == nil {
		return "", asking.ErrUnusable
	}
	issue := []rune(strings.TrimSpace(*outcome.Issue))
	return string(issue[:min(200, len(issue))]), nil
}
