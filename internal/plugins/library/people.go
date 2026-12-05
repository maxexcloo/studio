package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) personIdeas(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["characters"] || !a.Access.Features["promptAssistant"] {
		respond(w, store.ErrForbidden)
		return
	}
	if l.visionModel == "" || l.Media == nil {
		plugin.Problem(w, 503, "Character suggestions are unavailable")
		return
	}
	var form struct {
		AssetIDs []int64  `json:"assetIds"`
		Request  string   `json:"request"`
		Avoid    []string `json:"avoid"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if len(form.AssetIDs) == 0 || len(form.AssetIDs) > 4 || len(form.Request) > 1024 ||
		len(form.Avoid) > 12 || len(strings.Join(form.Avoid, "")) > 1024 {
		plugin.Problem(w, 400, "Choose up to four reference images and a short request")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if !respond(w, l.Store.CheckModel(ctx, a, l.visionModel)) {
		return
	}
	images := make([]string, 0, len(form.AssetIDs))
	for _, id := range form.AssetIDs {
		entry, err := l.Store.Reference(ctx, a.ID, id)
		if !respond(w, err) {
			return
		}
		if entry.Kind != "image" {
			respond(w, sql.ErrNoRows)
			return
		}
		content, ok := l.imagePreview(w, entry)
		if !ok {
			return
		}
		images = append(images, content)
	}
	optionsPrompt, _ := json.Marshal(map[string]any{"request": form.Request, "avoid": form.Avoid})
	instruction := "Suggest up to five fictional character names inspired by the reference images. Return only a JSON array of short strings. Follow the request if provided and exclude names in avoid. Preferences: " + string(optionsPrompt)
	answer, err := l.Radiance.Vision(ctx, l.visionModel, instruction, images)
	if err != nil {
		upstream(w, err)
		return
	}
	var names []string
	if err := json.Unmarshal([]byte(answer), &names); err != nil {
		plugin.Problem(w, 502, "Radiance returned invalid character suggestions")
		return
	}
	result := make([]string, 0, 5)
	for _, name := range names {
		name = strings.TrimSpace(name)
		if name != "" && len(name) <= 100 && !slices.Contains(result, name) && !slices.Contains(form.Avoid, name) {
			result = append(result, name)
			if len(result) == 5 {
				break
			}
		}
	}
	plugin.JSON(w, 200, map[string][]string{"options": result})
}
