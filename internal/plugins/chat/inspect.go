package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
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
		MediaID int64 `json:"mediaId"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	result, err := s.Inspect(r.Context(), a, form.MediaID)
	if respond(w, err) {
		plugin.JSON(w, 200, result)
	}
}

// Inspect has the assistant's vision model look for a clear defect in a gallery image or a miss of
// its prompt.
func (s *service) Inspect(ctx context.Context, a store.Account, id int64) (inspection, error) {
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
	image, err := s.Media.ThumbnailURL(item, 1<<20)
	if err != nil {
		slog.Warn("Inspect Image could not read the image", "media", id, "error", err)
		return inspection{Status: "unavailable", Reason: "Studio could not read this image"}, nil
	}
	return s.inspectImage(ctx, a, item.Prompt, image), nil
}

// inspectImage reads the image as chat's image reads do: a cloud model that reads images
// (AskVision), else a Radiance one (LocalVision).
func (s *service) inspectImage(ctx context.Context, a store.Account, prompt, image string) inspection {
	ctx = radiance.WithJob(ctx, "inspect")
	input := []rune(prompt)
	summary, _ := json.Marshal(string(input[:min(4096, len(input))]))
	instruction := prompts.Lines("Look for a significant visual defect or mismatch with the generation prompt, and name it in one short line in Australian English; an empty string when there is no clear problem.",
		prompts.Data("the quoted prompt"), prompts.JSON(`{"issue": "<the problem, or empty>"}`), "Original generation prompt: "+string(summary))
	reply, ok, err := s.Assistant.AskVision(radiance.WithMaxTokens(ctx, 400), []radiance.ChatMessage{{Role: "user", Content: instruction, Images: []string{image}}})
	if err == nil && !ok {
		var models []radiance.Model
		if models, err = s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
			model, found := s.Assistant.LocalVision(ctx, models, true)
			if !found {
				return inspection{Status: "unavailable", Reason: "No model can read images right now"}
			}
			reply, err = s.Radiance.Vision(ctx, model, instruction, []string{image})
		}
	}
	var outcome struct {
		Issue *string `json:"issue"`
	}
	if err == nil {
		err = radiance.ReplyJSON(reply, &outcome)
	}
	if err != nil || outcome.Issue == nil {
		slog.Warn("Inspect Image got no inspection", "error", err)
		return inspection{Status: "unavailable", Reason: "Studio could not inspect this image right now"}
	}
	issue := []rune(strings.TrimSpace(*outcome.Issue))
	if len(issue) == 0 {
		return inspection{Status: "clear", Reason: "No clear problem found"}
	}
	return inspection{Status: "issue", Issue: string(issue[:min(200, len(issue))])}
}
