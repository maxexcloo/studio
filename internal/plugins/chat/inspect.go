package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/store"
)

type inspection struct {
	Status string `json:"status"`
	Issue  string `json:"issue,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func (s *service) inspect(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["promptAssistant"] {
		respond(w, store.ErrForbidden)
		return
	}
	var form struct {
		Model   string `json:"model"`
		MediaID int64  `json:"mediaId"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.MediaID < 1 {
		respond(w, errInput)
		return
	}
	ctx := r.Context()
	item, err := s.Store.Media(ctx, a.ID, form.MediaID)
	if !respond(w, err) {
		return
	}
	if item.Kind != "image" || item.DeletedAt != nil || item.Hidden {
		respond(w, sql.ErrNoRows)
		return
	}
	if _, err := s.model(ctx, a, form.Model); !respond(w, err) {
		return
	}
	guidance, err := library.Instruction(ctx, s.Services, a, "inspect-image")
	if !respond(w, err) {
		return
	}
	result := inspection{Status: "unavailable", Reason: "Studio could not read the selected image"}
	if s.Media != nil {
		if image, err := s.Media.ThumbnailURL(item, 1<<20); err == nil {
			result = s.inspectImage(ctx, form.Model, guidance, item.Prompt, image)
		}
	}
	plugin.JSON(w, 200, result)
}

func (s *service) inspectImage(ctx context.Context, model, guidance, prompt, image string) inspection {
	input := []rune(prompt)
	summary, _ := json.Marshal(string(input[:min(4096, len(input))]))
	reply, err := s.Radiance.Vision(ctx, model,
		guidance+" Return JSON with one string field named issue. Use an empty string when there is no clear problem. Write in American English. Original generation prompt: "+string(summary),
		[]string{image})
	var outcome struct {
		Issue *string `json:"issue"`
	}
	if err != nil || json.Unmarshal([]byte(reply), &outcome) != nil || outcome.Issue == nil {
		return inspection{Status: "unavailable", Reason: "The selected model did not return an inspection"}
	}
	issue := []rune(strings.TrimSpace(*outcome.Issue))
	if len(issue) == 0 {
		return inspection{Status: "clear"}
	}
	return inspection{Status: "issue", Issue: string(issue[:min(200, len(issue))])}
}
