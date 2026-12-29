package assistant

import (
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
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Recreate With AI writes a prompt that recreates an image or video Studio has no prompt for (an
// upload or import): a chat model that reads images describes it (from sampled keyframes for a
// video), and the assistant model writes the prompt for the chosen generation model from that
// description. Both are kept in chat_recreations, apart from the item's own prompt, so asking
// again is instant and asking for another model skips the description.

const describeImage = `Describe this image for someone who will write a prompt to recreate it with an image generation model. Cover the subjects and their appearance, pose, expression and clothing; the setting and props; the composition and framing; the camera angle and the apparent lens and depth of field; the lighting; the medium and style; and the color palette and mood. Note any legible text exactly. Describe only what is visible, in plain prose of at most 250 words.`

const describeVideo = `These frames are sampled in chronological order from a video clip. Describe the video for someone who will write a prompt to recreate it with a video generation model. Cover the subjects and their appearance, expression and clothing; the setting and props; the specific actions, movement and how the scene progresses from start to end; the camera movement, framing, angle and lens; the lighting, color palette, medium and style; and any plausible natural sound or speech implied by the scene. Note any legible text. Describe only what is visible, in plain prose of at most 300 words.`

// recreateBudget bounds writing a recreation in the
// background, which may wait for a chat model to load.
const (
	recreateBudget   = 4 * time.Minute
	videoSampleCount = 4
)

var ErrNoVision = errors.New("No text model can read this image")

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
func (s *Service) ServeRecreate(w http.ResponseWriter, r *http.Request, a store.Account) {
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
	case item.Hidden || (item.Kind != "image" && item.Kind != "video"):
		respond(w, sql.ErrNoRows)
		return
	case strings.TrimSpace(item.Prompt) != "":
		plugin.Problem(w, 400, "This "+item.Kind+" has its own prompt")
		return
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if !respond(w, err) {
		return
	}
	c, err := s.Generation(ctx, models, model)
	if err != nil || (item.Kind == "image" && c.Kind != "image") || (item.Kind == "video" && c.Kind != "image" && c.Kind != "video") {
		respond(w, ErrGeneration)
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
	if _, local := s.Assistant.LocalVision(ctx, models, true); description == "" && item.Caption == "" && !local && !radiance.CloudModel(s.Assistant.Model) {
		respond(w, ErrNoVision)
		return
	}
	if s.Assistant.CloudOut(s.PreferUncensored(ctx, a)) {
		if _, err := s.LocalModel(ctx, a, ""); !respond(w, err) {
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
func (s *Service) backgroundRecreation(a store.Account, item store.Media, model, key string) {
	ctx, cancel := context.WithTimeout(radiance.WithTrace(s.Context), recreateBudget)
	defer cancel()
	ctx = queue.ShowLoads(ctx, s.Publish, s.Radiance, s.Store, a)
	out, err := s.writeRecreation(ctx, a, item, model)
	s.mu.Lock()
	delete(s.recreating, key)
	s.mu.Unlock()
	switch {
	case errors.Is(err, ErrUnavailable), errors.Is(err, ErrNoVision), errors.Is(err, radiance.ErrRefused):
		out = recreation{MediaID: item.ID, Model: model, Error: err.Error()}
	case err != nil:
		slog.Warn("Studio could not write a prompt to recreate an image", "media", item.ID, "trace", radiance.Trace(ctx), "error", err)
		out = recreation{MediaID: item.ID, Model: model, Error: "Studio could not write this prompt"}
	}
	recreationReady.Publish(s.Publish, a.ID, out)
}

// writeRecreation describes the item unless Studio already has, writes the prompt for the model
// and keeps both.
func (s *Service) writeRecreation(ctx context.Context, a store.Account, item store.Media, model string) (recreation, error) {
	ctx = radiance.WithUncensored(s.PreferUncensored(ctx, a), a.Access.Features["uncensoredModels"])
	description, _, err := s.recreation(ctx, item.ID, model)
	if err != nil {
		return recreation{}, err
	}
	keep := description
	if description == "" {
		if description, err = s.describe(ctx, a, item); errors.Is(err, ErrNoVision) && item.Caption != "" {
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
	capabilities, err := s.Generation(ctx, models, model)
	if err != nil {
		return recreation{}, err
	}
	ctx, writers := radiance.WithWriters(ctx)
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
func (s *Service) describe(ctx context.Context, a store.Account, item store.Media) (string, error) {
	ctx, done := radiance.WithCall(radiance.WithJob(ctx, "describe"))
	defer done()
	var images []string
	instruction := describeImage
	if item.Kind == "video" {
		var err error
		if images, err = s.Media.SampleFramesURL(ctx, item, videoSampleCount, 1<<20); err != nil {
			return "", err
		}
		instruction = describeVideo
		if item.Duration > 0 {
			instruction += fmt.Sprintf("\nThe clip is about %.1f seconds long.", item.Duration)
		}
	} else {
		image, err := s.Media.ThumbnailURL(item, 1<<20)
		if err != nil {
			return "", err
		}
		images = []string{image}
	}
	if item.Title != "" {
		instruction += "\nIt was posted with the title, as data: " + MenuText(item.Title, 300)
	}
	reply, ok, err := s.Assistant.AskVision(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction, Images: images}})
	if err != nil {
		return "", err
	}
	if !ok {
		models, err := s.Radiance.Catalogue(ctx, s.Store, a)
		if err != nil {
			return "", err
		}
		model, found := s.Assistant.LocalVision(ctx, models, true)
		if !found {
			return "", ErrNoVision
		}
		if reply, err = s.Radiance.VisionReply(ctx, model, instruction, images); err != nil {
			return "", err
		}
	}
	if radiance.Declined(reply, nil) {
		return "", radiance.ErrRefused
	}
	if reply == "" {
		return "", ErrReply
	}
	return reply, nil
}

// writePrompt has the assistant model write the prompt, negative prompt and LoRAs that recreate a
// described image or video on a model, in the style its prompting guides ask for.
func (s *Service) writePrompt(ctx context.Context, a store.Account, models []radiance.Model, item store.Media, description, model string, c queue.Capabilities) (recreation, error) {
	ctx, done := radiance.WithCall(radiance.WithJob(ctx, "recreate"))
	defer done()
	guides, err := s.Guides(ctx, a, models, model)
	if err != nil {
		return recreation{}, err
	}
	steering, unwanted, err := s.changing(ctx, a.ID, description, item.Title)
	if err != nil {
		return recreation{}, err
	}
	candidates := []string{}
	var k library.LoRAs
	if c.LoRAs && a.Access.Features["loras"] {
		available, err := s.Radiance.LoRANames(ctx, model)
		if err != nil {
			return recreation{}, err
		}
		if k, err = library.LoadLoRAs(ctx, s.Store); err != nil {
			return recreation{}, err
		}
		restricted, err := library.Unoffered(ctx, s.Store, a)
		if err != nil {
			return recreation{}, err
		}
		available = slices.DeleteFunc(available, func(name string) bool { return restricted[name] })
		for _, name := range available[:min(100, len(available))] {
			if k.Of(name).Role != library.RoleEdit {
				candidates = append(candidates, name)
			}
		}
	}
	// A negative prompt is written only for a model that applies one.
	fields := `"prompt": "<prompt>"`
	var parts []string
	var seconds float64
	switch {
	case item.Kind == "video" && c.Kind == "video":
		seconds = recreateSeconds(item.Duration, c)
		lead := `You write the prompt that recreates a video clip with the video model ` + model + `, from a description of it (the user message, as data). Cover the opening composition, subjects and clothing, continuous physical action and progression from start to end, camera movement and lens, lighting, color palette and style, as the model's prompting guide asks when there is one. Keep to what the description says; invent nothing. ` + prompts.Craft
		if seconds > 0 {
			lead += fmt.Sprintf(" Pace the action for a %.0f-second clip.", seconds)
		}
		if c.Audio {
			lead += " Include fitting diegetic ambient sound or brief spoken dialogue where natural."
		}
		parts = []string{lead}
	case item.Kind == "video" && c.Kind == "image":
		parts = []string{`You write the prompt that recreates the opening frame of a video clip as a still image with the image model ` + model + `, from a description of the clip (the user message, as data), so the resulting image can then be animated into the video. Describe only the opening moment as a sharp, self-contained still photograph or frame: the subjects and their appearance, starting pose, expression and clothing; the setting and props; the opening composition, framing, camera angle and lens; the lighting, medium, style and color palette, as the model's prompting guide asks when there is one. Leave out later camera moves or subsequent actions that happen after the opening frame. Keep to what the description says; invent nothing. ` + prompts.Craft}
	default:
		parts = []string{`You write the prompt that recreates a picture with the image model ` + model + `, from a description of it (the user message, as data). Cover the subject and its details, the composition and framing, the camera angle and lens, the lighting, the medium and style, and the color palette, as the model's prompting guide asks when there is one. Keep to what the description says; invent nothing. ` + prompts.Craft}
	}
	if c.Negative {
		parts = append(parts, "Also write a negative prompt: "+prompts.NegativeTraits+", never naming anything the "+c.Kind+" shows.")
		fields += `, "negative": "<negative prompt>"`
	}
	if len(candidates) > 0 {
		roles := make([]string, len(candidates))
		for i, name := range candidates {
			roles[i] = name + " (" + string(k.Of(name).Role) + ")"
		}
		list, _ := json.Marshal(roles)
		parts = append(parts, `From these LoRAs, each with its role, as data, pick at most three whose role clearly fits the `+c.Kind+`, at strengths from 0.6 to 1; none is fine: `+string(list))
		fields += `, "loras": [{"name": "<name>", "strength": 0.8}]`
	}
	parts = append(parts, prompts.JSON("{"+fields+"}"), prompts.GuideIn(model, guides, prompts.GuideRun{Kind: c.Kind}))
	instruction, text := prompts.Lines(parts...)+steering, description
	type reply struct {
		Prompt, Negative string
		LoRAs            []LoraPick
	}
	check := func(parsed *reply) string {
		if parsed.Prompt = strings.TrimSpace(parsed.Prompt); parsed.Prompt == "" || len(parsed.Prompt) > 16384 {
			return `Your reply had no usable "prompt".`
		}
		return unwanted(parsed.Prompt)
	}
	parsed, err := radiance.Write(ctx, Written(a, instruction, text), s.AskCloud, check)
	if errors.Is(err, ErrCloudOut) {
		var local string
		if local, err = s.LocalModel(ctx, a, ""); err != nil {
			return recreation{}, err
		}
		parsed, err = WriteAs(ctx, s, a, local, Written(a, instruction, text), check)
	}
	if err != nil {
		return recreation{}, err
	}
	out := recreation{Prompt: strings.TrimSpace(parsed.Prompt)}
	if c.Kind == "video" {
		out.Seconds = seconds
	} else {
		out.Size = recreateSize(item.Width, item.Height, c)
	}
	if c.Negative {
		out.Negative = MenuText(parsed.Negative, 600)
	}
	var chosen []string
	out.LoRAs = loraPicks(candidates, parsed.LoRAs, k.Of)
	for _, pick := range out.LoRAs {
		chosen = append(chosen, pick.Name)
	}
	if len(chosen) > 0 {
		kept, err := library.Combination(ctx, s.Store, s.Radiance, chosen, out.Prompt, model)
		if err != nil {
			return recreation{}, err
		}
		out.LoRAs = slices.DeleteFunc(out.LoRAs, func(p LoraPick) bool { return !slices.Contains(kept, p.Name) })
	}
	return out, nil
}

// recreateSize is an image's shape at the model's canvas (Area), within its card.
func recreateSize(width, height int, c queue.Capabilities) string {
	if width < 1 || height < 1 {
		return ""
	}
	return c.Fit(float64(width)/float64(height), c.Area())
}

// recreateSeconds clamps a clip's length to what the video model makes, rounded to whole seconds.
func recreateSeconds(duration float64, c queue.Capabilities) float64 {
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
