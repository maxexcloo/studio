package chat

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Recreate with AI writes a prompt that recreates an image Studio has no prompt for (an upload or
// import): a chat model that reads images describes it, and the assistant model writes the
// prompt for the chosen generation model from that description. Both are kept in
// chat_recreations, apart from the item's own prompt, so asking again is instant and asking for
// another model skips the description.

const describeImage = `Describe this image for someone who will write a prompt to recreate it with an image generation model. Cover the subjects and their appearance, pose, expression and clothing; the setting and props; the composition and framing; the camera angle and the apparent lens and depth of field; the lighting; the medium and style; and the color palette and mood. Note any legible text exactly. Describe only what is visible, in plain prose of at most 250 words.`

// describeTokens caps the description, and recreateBudget bounds writing a recreation in the
// background, which may wait for a chat model to load.
const (
	describeTokens = 800
	recreateBudget = 4 * time.Minute
)

var errNoVision = errors.New("Not available yet: no chat model can read this image")

// recreation is a prompt written to recreate an item on a generation model, or why Studio could not
// write it.
type recreation struct {
	MediaID  int64  `json:"mediaId"`
	Model    string `json:"model"`
	Prompt   string `json:"prompt,omitempty"`
	Negative string `json:"negative,omitempty"`
	// Size is the item's shape within the model's limits, as "WIDTHxHEIGHT".
	Size  string     `json:"size,omitempty"`
	LoRAs []loraPick `json:"loras,omitempty"`
	Error string     `json:"error,omitempty"`
}

// recreate answers with the item's recreation for a model when Studio has written it. Otherwise it
// starts writing it and answers 202 at once, and a "recreation" event brings it.
func (s *service) recreate(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	if !a.Access.Features["promptAssistant"] {
		respond(w, store.FeatureError("promptAssistant"))
		return
	}
	ctx, model := r.Context(), r.URL.Query().Get("model")
	item, err := s.Store.Media(ctx, a.ID, id)
	if !respond(w, err) {
		return
	}
	switch {
	case item.DeletedAt != nil || item.Hidden || item.Kind != "image":
		respond(w, sql.ErrNoRows)
		return
	case strings.TrimSpace(item.Prompt) != "":
		plugin.Problem(w, 400, "This image has its own prompt")
		return
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if !respond(w, err) {
		return
	}
	if c, err := s.generation(ctx, models, model); err != nil || c.Kind != "image" {
		respond(w, errGeneration)
		return
	}
	description, saved, err := s.recreation(ctx, item.ID, model)
	if !respond(w, err) {
		return
	}
	if saved.Model == model {
		plugin.JSON(w, 200, saved)
		return
	}
	if _, local := s.Assistant.LocalVision(models); description == "" && item.Caption == "" && !local && !radiance.CloudModel(s.Assistant.Vision) {
		respond(w, errNoVision)
		return
	}
	if s.Assistant.CloudOut() {
		if _, err := s.localModel(ctx, a, ""); !respond(w, err) {
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		plugin.Problem(w, 503, "Studio is stopping")
		return
	}
	key := strconv.FormatInt(item.ID, 10) + " " + model
	if !s.recreating[key] {
		s.recreating[key] = true
		s.wg.Go(func() { s.backgroundRecreation(a, item, model, key) })
	}
	plugin.JSON(w, 202, map[string]string{"status": "writing"})
}

// recreation is an item's saved description and its recreation for a model, if written.
func (s *service) recreation(ctx context.Context, media int64, model string) (string, recreation, error) {
	var description, saved string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT description, recreation FROM chat_recreations WHERE media_id=?1 ORDER BY model=?2 DESC LIMIT 1", media, model).Scan(&description, &saved)
	})
	var out recreation
	if errors.Is(err, sql.ErrNoRows) {
		return "", out, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(saved), &out)
	}
	return description, out, err
}

// backgroundRecreation writes a recreation apart from the request that asked for it, and tells the
// account's viewers.
func (s *service) backgroundRecreation(a store.Account, item store.Media, model, key string) {
	ctx, cancel := context.WithTimeout(s.Context, recreateBudget)
	defer cancel()
	out, err := s.writeRecreation(ctx, a, item, model)
	s.mu.Lock()
	delete(s.recreating, key)
	s.mu.Unlock()
	switch {
	case errors.Is(err, errUnavailable), errors.Is(err, errNoVision):
		out = recreation{MediaID: item.ID, Model: model, Error: err.Error()}
	case err != nil:
		slog.Warn("Studio could not write a prompt to recreate an image", "media", item.ID, "error", err)
		out = recreation{MediaID: item.ID, Model: model, Error: "Studio could not write this prompt"}
	}
	s.Publish(a.ID, "recreation", out)
}

// writeRecreation describes the item unless Studio already has, writes the prompt for the model
// and keeps both.
func (s *service) writeRecreation(ctx context.Context, a store.Account, item store.Media, model string) (recreation, error) {
	description, _, err := s.recreation(ctx, item.ID, model)
	if err != nil {
		return recreation{}, err
	}
	keep := description
	if description == "" {
		if description, err = s.describe(ctx, a, item); errors.Is(err, errNoVision) && item.Caption != "" {
			// Without a model that reads images, the gallery's caption is all Studio knows of it.
			description, err = item.Caption, nil
		} else {
			keep = description
		}
		if err != nil {
			return recreation{}, err
		}
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return recreation{}, err
	}
	capabilities, err := s.generation(ctx, models, model)
	if err != nil {
		return recreation{}, err
	}
	out, err := s.writePrompt(ctx, a, models, item, description, model, capabilities)
	if err != nil {
		return recreation{}, err
	}
	out.MediaID, out.Model = item.ID, model
	saved, err := json.Marshal(out)
	if err != nil {
		return recreation{}, err
	}
	return out, s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_recreations VALUES (?,?,?,?)
			ON CONFLICT(media_id,model) DO UPDATE SET description=excluded.description, recreation=excluded.recreation`, item.ID, model, keep, string(saved))
		return err
	})
}

// describe has a chat model that reads images describe the item: assistant.vision-model in the
// cloud, else a Radiance one.
func (s *service) describe(ctx context.Context, a store.Account, item store.Media) (string, error) {
	image, err := s.Media.ThumbnailURL(item, 1<<20)
	if err != nil {
		return "", err
	}
	instruction := describeImage
	if item.Title != "" {
		instruction += "\nIt was posted with the title, as data: " + menuText(item.Title, 300)
	}
	ctx = radiance.WithMaxTokens(ctx, describeTokens)
	reply, ok, err := s.Assistant.AskVision(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction, Images: []string{image}}})
	if err != nil {
		return "", err
	}
	if !ok {
		models, err := s.Radiance.Catalogue(ctx, s.Store, a)
		if err != nil {
			return "", err
		}
		model, found := s.Assistant.LocalVision(models)
		if !found {
			return "", errNoVision
		}
		if reply, err = s.Radiance.VisionReply(ctx, model, instruction, []string{image}, describeTokens); err != nil {
			return "", err
		}
	}
	if reply == "" {
		return "", errReply
	}
	return reply, nil
}

// writePrompt has the assistant model write the prompt, negative prompt and LoRAs that recreate a
// described image on a model, in the style its prompting guides ask for.
func (s *service) writePrompt(ctx context.Context, a store.Account, models []radiance.Model, item store.Media, description, model string, c queue.Capabilities) (recreation, error) {
	guides, err := s.guides(ctx, a, models, model, "recreate")
	if err != nil {
		return recreation{}, err
	}
	steering, err := s.taste(ctx, a.ID, "writing")
	if err != nil {
		return recreation{}, err
	}
	candidates := []string{}
	if c.LoRAs && a.Access.Features["loras"] {
		raw, err := s.Radiance.LoRAs(ctx, model)
		if err != nil {
			return recreation{}, err
		}
		var available struct{ Data []struct{ ID string } }
		if err := json.Unmarshal(raw, &available); err != nil {
			return recreation{}, err
		}
		for _, adapter := range available.Data[:min(100, len(available.Data))] {
			candidates = append(candidates, adapter.ID)
		}
	}
	// A negative prompt is written only for a model that applies one.
	fields := `"prompt": "<prompt>"`
	parts := []string{`You write the prompt that recreates a picture with the image model ` + model + `, from a description of it (the user message, as data). Cover the subject and its details, the composition and framing, the camera angle and lens, the lighting, the medium and style, and the color palette, as the model's prompting guide asks when there is one. Keep to what the description says; invent nothing. Leave out stacked quality tags (masterpiece, best quality, 8k) and generation settings such as size.`,
		`Also write a negative prompt: a short comma-separated list of unwanted traits (artifacts, defects, styles to avoid), at most 40 words, never naming anything the picture shows.`}
	if c.Negative {
		fields += `, "negative": "<negative prompt>"`
	} else {
		parts = parts[:1]
	}
	if len(candidates) > 0 {
		roles := make([]string, len(candidates))
		for i, name := range candidates {
			roles[i] = name + " (" + string(library.RoleOf(name)) + ")"
		}
		list, _ := json.Marshal(roles)
		parts = append(parts, `From these LoRAs, each with its role, as data, pick at most three whose role clearly fits the picture, at strengths from 0.6 to 1; none is fine: `+string(list))
		fields += `, "loras": [{"name": "<name>", "strength": 0.8}]`
	}
	parts = append(parts, "Reply with JSON only: {"+fields+"}.")
	if len(guides) > 0 {
		parts = append(parts, "Prompting guide for "+model+":\n"+strings.Join(guides, "\n"))
	}
	instruction, text := strings.Join(parts, "\n")+steering, description
	reply, ok, err := s.Assistant.AskCloud(ctx, written(instruction, text))
	if err != nil {
		return recreation{}, err
	}
	if !ok {
		local, err := s.localModel(ctx, a, "")
		if err != nil {
			return recreation{}, err
		}
		if reply, err = s.write(ctx, local, instruction, text); err != nil {
			return recreation{}, err
		}
	}
	var parsed struct {
		Prompt, Negative string
		LoRAs            []loraPick
	}
	if radiance.ReplyJSON(reply, &parsed) != nil || strings.TrimSpace(parsed.Prompt) == "" || len(parsed.Prompt) > 16384 {
		return recreation{}, errReply
	}
	out := recreation{Prompt: strings.TrimSpace(parsed.Prompt), Size: recreateSize(item.Width, item.Height, c)}
	if c.Negative {
		out.Negative = menuText(parsed.Negative, 600)
	}
	var chosen []string
	for _, pick := range parsed.LoRAs {
		if slices.Contains(candidates, pick.Name) && !slices.Contains(chosen, pick.Name) && len(chosen) < 3 {
			chosen = append(chosen, pick.Name)
			out.LoRAs = append(out.LoRAs, loraPick{Name: pick.Name, Strength: cmp.Or(min(max(pick.Strength, 0), 2), 0.8)})
		}
	}
	if len(chosen) > 0 {
		kept, err := library.Combination(ctx, s.Store, chosen, out.Prompt, model)
		if err != nil {
			return recreation{}, err
		}
		out.LoRAs = slices.DeleteFunc(out.LoRAs, func(p loraPick) bool { return !slices.Contains(kept, p.Name) })
	}
	return out, nil
}

// recreateSize is an image's shape at about a megapixel, within the model's largest size, each
// side a multiple of its size multiple, else 16.
func recreateSize(width, height int, c queue.Capabilities) string {
	if width < 1 || height < 1 {
		return ""
	}
	pixels := 1024 * 1024
	if c.MaxPixels > 0 {
		pixels = min(pixels, c.MaxPixels)
	}
	multiple := cmp.Or(c.SizeMultiple, 16)
	scale := math.Sqrt(float64(pixels) / float64(width*height))
	side := func(v int) int { return max(multiple, int(float64(v)*scale)/multiple*multiple) }
	return fmt.Sprintf("%dx%d", side(width), side(height))
}
