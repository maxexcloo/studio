package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Recreate With AI writes a prompt that recreates an image or video Studio has no prompt for (an
// upload or import): a chat model that reads images describes it (from sampled keyframes for a
// video), and the assistant model writes the prompt for the chosen generation model from that
// description. Both are kept in chat_recreations, apart from the item's own prompt, so asking
// again is instant and asking for another model skips the description.

// recreateBudget bounds writing a recreation in the
// background, which may wait for a chat model to load.
const (
	recreateBudget   = 4 * time.Minute
	videoSampleCount = 4
)

// recreation is a prompt written to recreate an item on a generation model, or why Studio could not
// write it.
type recreation struct {
	MediaID  int64  `json:"mediaId"`
	Model    string `json:"model"`
	Prompt   string `json:"prompt,omitempty"`
	Negative string `json:"negative,omitempty"`
	// Size is the item's shape within the model's limits, as "WIDTHxHEIGHT".
	Size string `json:"size,omitempty"`
	// Seconds is a video's target length in seconds, clamped to the model's limits.
	Seconds float64    `json:"seconds,omitempty"`
	LoRAs   []LoraPick `json:"loras,omitempty"`
	// Writer is the text model that wrote the prompt.
	Writer string `json:"writer,omitempty"`
	Error  string `json:"error,omitempty"`
}

type RecreateQuery struct {
	Model string `json:"-" query:"model"`
}

// RecreateAnswer is an item's saved recreation, or that it is being written.
type RecreateAnswer struct{}

func (RecreateAnswer) TypeScript() string { return "AssistantRecreation | { status: string }" }

// ServeRecreate answers with the item's recreation for a model when Studio has written it. Otherwise it
// starts writing it and answers 202 at once, and a "recreation" event brings it.
func (s *Service) ServeRecreate(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	id, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	if !a.Access.Features["promptAssistant"] {
		respond(w, accounts.FeatureError("promptAssistant"))
		return
	}
	ctx, model := r.Context(), r.URL.Query().Get("model")
	item, err := s.recreatable(ctx, a, id, model)
	if own, ok := errors.AsType[ownPrompt](err); ok {
		plugin.Problem(w, 400, own.Error())
		return
	}
	if !respond(w, err) {
		return
	}
	if item.saved.Model == model {
		plugin.JSON(w, 200, item.saved)
		return
	}
	ctx = choosing.WithAccount(ctx, a)
	_, local := s.Assistant.LocalVision(ctx, item.models, true)
	if _, usual := s.Assistant.Default(ctx); item.description == "" && item.Caption == "" && !local && !modelnames.IsCloud(usual) {
		respond(w, choosing.ErrNoVision)
		return
	}
	if s.Assistant.CloudOut(s.WriteFor(ctx, a)) {
		if _, err := s.Texts().LocalModel(ctx, a, ""); !respond(w, err) {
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
		s.wg.Go(func() { s.backgroundRecreation(a, item.Media, model, key) })
	}
	plugin.JSON(w, 202, map[string]string{"status": "writing"})
}

// ownPrompt refuses to write a prompt for an item that has one, and names its kind.
type ownPrompt string

func (kind ownPrompt) Error() string { return "This " + string(kind) + " has its own prompt" }

// unprompted is an item without a prompt, the models one may be written for, and what is saved of it: how it
// was described and its recreation for a model, each empty until written.
type unprompted struct {
	items.Media
	models      []radiance.Model
	description string
	saved       recreation
}

// recreatable is an item a prompt can be written for on a model, as it has none.
func (s *Service) recreatable(ctx context.Context, a accounts.Account, id int64, model string) (item unprompted, err error) {
	if item.Media, err = s.Store.Items.Media(ctx, a.ID, id); err != nil {
		return item, err
	}
	switch {
	case item.Hidden || (item.Kind != "image" && item.Kind != "video"):
		return item, sql.ErrNoRows
	case strings.TrimSpace(item.Prompt) != "":
		return item, ownPrompt(item.Kind)
	}
	if item.models, err = s.Radiance.Catalogue(ctx, s.Store.Models, a); err != nil {
		return item, err
	}
	c, err := s.Generation(ctx, item.models, model)
	if err != nil || (item.Kind == "image" && c.Kind != "image") || (item.Kind == "video" && c.Kind != "image" && c.Kind != "video") {
		return item, ErrGeneration
	}
	if item.description, item.saved, err = s.recreation(ctx, item.ID, model); err != nil || item.saved.Model != model {
		return item, err
	}
	// One naming what Taste has since marked never is written again, but for what the picture shows.
	never, err := s.neverBut(ctx, a.ID, cmp.Or(item.description, item.Caption), item.Title)
	if err != nil {
		return item, err
	}
	if taste.Unwanted(item.saved.Prompt, never) != "" {
		item.saved = recreation{}
		return item, nil
	}
	unused, err := s.neverLoRA(ctx, a.ID)
	item.saved.LoRAs = slices.DeleteFunc(item.saved.LoRAs, func(pick LoraPick) bool { return unused(pick.Name) })
	return item, err
}

// recreation is an item's saved description and its recreation for a model, if written.
func (s *Service) recreation(ctx context.Context, media int64, model string) (string, recreation, error) {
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
func (s *Service) backgroundRecreation(a accounts.Account, item items.Media, model, key string) {
	ctx, cancel := context.WithTimeout(radiance.WithTrace(s.Context), recreateBudget)
	defer cancel()
	ctx = fleet.ShowLoads(ctx, s.Publish, s.Radiance, s.Store, a)
	out, err := s.writeRecreation(ctx, a, item, model)
	s.mu.Lock()
	delete(s.recreating, key)
	s.mu.Unlock()
	switch {
	case errors.Is(err, choosing.ErrUnavailable), errors.Is(err, choosing.ErrNoVision), errors.Is(err, radiance.ErrRefused):
		out = recreation{MediaID: item.ID, Model: model, Error: err.Error()}
	case err != nil:
		slog.Warn("Studio could not write a prompt to recreate an image", "media", item.ID, "trace", radiance.Trace(ctx), "error", err)
		out = recreation{MediaID: item.ID, Model: model, Error: "Studio could not write this prompt"}
	}
	recreationReady.Publish(s.Publish, a.ID, out)
}

// writeRecreation describes the item unless Studio already has, writes the prompt for the model
// and keeps both.
func (s *Service) writeRecreation(ctx context.Context, a accounts.Account, item items.Media, model string) (recreation, error) {
	ctx = asking.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	description, _, err := s.recreation(ctx, item.ID, model)
	if err != nil {
		return recreation{}, err
	}
	keep := description
	if description == "" {
		if description, err = s.describe(ctx, a, item); errors.Is(err, choosing.ErrNoVision) && item.Caption != "" {
			// Without a model that reads images, the gallery's caption is all Studio knows of it.
			description, err = item.Caption, nil
		} else {
			keep = description
		}
		if err != nil {
			return recreation{}, err
		}
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return recreation{}, err
	}
	capabilities, err := s.Generation(ctx, models, model)
	if err != nil {
		return recreation{}, err
	}
	ctx, writers := asking.WithWriters(ctx)
	out, err := s.writePrompt(ctx, a, models, item, description, model, capabilities)
	if err != nil {
		return recreation{}, err
	}
	out.MediaID, out.Model, out.Writer = item.ID, model, writers.Last()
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

// describe has a chat model that reads images describe the item (or sampled keyframes of a video):
// a cloud one (AskVision), else a Radiance one.
func (s *Service) describe(ctx context.Context, a accounts.Account, item items.Media) (string, error) {
	d := seeing.Described{Clip: item.Kind == "video", Seconds: item.Duration, Title: item.Title}
	if d.Clip {
		var err error
		if d.Images, err = s.Media.SampleFramesURL(ctx, item, videoSampleCount, 1<<20); err != nil {
			return "", err
		}
	} else {
		image, err := s.Media.ThumbnailURL(item, 1<<20)
		if err != nil {
			return "", err
		}
		d.Images = []string{image}
	}
	return s.reader(a).Describe(ctx, d)
}

// writePrompt has the assistant model write the prompt, negative prompt and LoRAs that recreate a
// described image or video on a model, in the style its prompting guides ask for.
func (s *Service) writePrompt(ctx context.Context, a accounts.Account, models []radiance.Model, item items.Media, description, model string, c capability.Set) (recreation, error) {
	about, err := s.aboutModel(ctx, a, models, model, target.GuideRun{Kind: c.Kind})
	if err != nil {
		return recreation{}, err
	}
	steering, unwanted, err := s.changing(ctx, a.ID, description, item.Title)
	if err != nil {
		return recreation{}, err
	}
	candidates := []string{}
	var k loras.LoRAs
	if c.LoRAs && a.Access.Features["loras"] {
		available, err := s.Radiance.LoRANames(ctx, model)
		if err != nil {
			return recreation{}, err
		}
		if k, err = loras.Load(ctx, s.Store); err != nil {
			return recreation{}, err
		}
		restricted, err := loras.Unoffered(ctx, s.Store, a)
		if err != nil {
			return recreation{}, err
		}
		unused, err := s.neverLoRA(ctx, a.ID)
		if err != nil {
			return recreation{}, err
		}
		available = slices.DeleteFunc(available, func(name string) bool { return restricted[name] || unused(name) })
		for _, name := range available[:min(100, len(available))] {
			if k.Of(name).Role != loras.RoleEdit {
				candidates = append(candidates, name)
			}
		}
	}
	ask := seeing.Recreation{Description: description, Clip: item.Kind == "video", Model: model, Kind: c.Kind, About: about, Audio: c.Audio,
		Negative: c.Negative, Steering: steering, Unwanted: unwanted}
	if ask.Clip && c.Kind == "video" {
		ask.Seconds = recreateSeconds(item.Duration, c)
	}
	for _, name := range candidates {
		ask.LoRAs = append(ask.LoRAs, seeing.LoRA{Name: name, Role: string(k.Of(name).Role)})
	}
	written, err := s.reader(a).Recreate(ctx, ask)
	if err != nil {
		return recreation{}, err
	}
	out := recreation{Prompt: written.Prompt, Negative: written.Negative}
	if c.Kind == "video" {
		out.Seconds = ask.Seconds
	} else {
		out.Size = recreateSize(item.Width, item.Height, c)
	}
	var chosen []string
	picked := make([]LoraPick, len(written.LoRAs))
	for i, pick := range written.LoRAs {
		picked[i] = LoraPick{Name: pick.Name, Strength: pick.Strength}
	}
	out.LoRAs = loraPicks(candidates, picked, k.Of)
	for _, pick := range out.LoRAs {
		chosen = append(chosen, pick.Name)
	}
	if len(chosen) > 0 {
		kept, err := loras.Combination(ctx, s.Store, s.Radiance, chosen, out.Prompt, model)
		if err != nil {
			return recreation{}, err
		}
		out.LoRAs = slices.DeleteFunc(out.LoRAs, func(p LoraPick) bool { return !slices.Contains(kept, p.Name) })
	}
	return out, nil
}

// recreateSize is an image's shape at the model's canvas (Area), within its card.
func recreateSize(width, height int, c capability.Set) string {
	if width < 1 || height < 1 {
		return ""
	}
	return c.Fit(float64(width)/float64(height), c.Area())
}

// recreateSeconds clamps a clip's length to what the video model makes, rounded to whole seconds.
func recreateSeconds(duration float64, c capability.Set) float64 {
	if duration <= 0 {
		return 0
	}
	sec := math.Round(duration)
	low, high := 3.0, 15.0
	if c.Length != nil && c.Length.FPS > 0 {
		if c.Length.MinFrames > 0 {
			low = math.Ceil(float64(c.Length.MinFrames) / c.Length.FPS)
		}
		if maxFrames := max(c.Length.MaxFrames, c.Length.MaxLongFrames); maxFrames > 0 {
			high = math.Floor(float64(maxFrames) / c.Length.FPS)
		}
	} else if c.MaxSeconds > 0 {
		high = math.Floor(c.MaxSeconds)
	}
	if high < low {
		high = low
	}
	return max(low, min(high, sec))
}
