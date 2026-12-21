package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type inspection struct {
	Status string `json:"status"`
	Issue  string `json:"issue,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func (s *service) inspect(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form struct {
		Model   string `json:"model"`
		MediaID int64  `json:"mediaId"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	result, err := s.Inspect(r.Context(), a, form.Model, form.MediaID)
	if respond(w, err) {
		plugin.JSON(w, 200, result)
	}
}

// Inspect asks a vision model whether a gallery image shows a clear defect or misses its prompt.
func (s *service) Inspect(ctx context.Context, a store.Account, model string, id int64) (inspection, error) {
	if !a.Access.Features["promptAssistant"] {
		return inspection{}, store.FeatureError("promptAssistant")
	}
	if id < 1 {
		return inspection{}, errInput
	}
	item, err := s.Store.Media(ctx, a.ID, id)
	if err != nil {
		return inspection{}, err
	}
	if item.Kind != "image" || item.Hidden {
		return inspection{}, sql.ErrNoRows
	}
	if _, err := s.model(ctx, a, model); err != nil {
		return inspection{}, err
	}
	result := inspection{Status: "unavailable", Reason: "Studio could not read the selected image"}
	if s.Media != nil {
		if image, err := s.Media.ThumbnailURL(item, 1<<20); err == nil {
			result = s.inspectImage(ctx, model, item.Prompt, image)
		}
	}
	return result, nil
}

func (s *service) inspectImage(ctx context.Context, model, prompt, image string) inspection {
	input := []rune(prompt)
	summary, _ := json.Marshal(string(input[:min(4096, len(input))]))
	reply, err := s.Radiance.Vision(ctx, model,
		prompts.Lines("Look for a significant visual defect or mismatch with the generation prompt, and name it in one short line in Australian English; an empty string when there is no clear problem.",
			prompts.Data("the quoted prompt"), prompts.JSON(`{"issue": "<the problem, or empty>"}`), "Original generation prompt: "+string(summary)),
		[]string{image})
	var outcome struct {
		Issue *string `json:"issue"`
	}
	if err != nil || radiance.ReplyJSON(reply, &outcome) != nil || outcome.Issue == nil {
		return inspection{Status: "unavailable", Reason: "The selected model did not return an inspection"}
	}
	issue := []rune(strings.TrimSpace(*outcome.Issue))
	if len(issue) == 0 {
		return inspection{Status: "clear"}
	}
	return inspection{Status: "issue", Issue: string(issue[:min(200, len(issue))])}
}
