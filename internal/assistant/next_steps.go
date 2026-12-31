package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// nextStepsCount caps a menu of changes to four high-signal options, chosen from the changesAsked its
// writer names, and nextStepsBudget bounds writing next steps in the background.
const (
	nextStepsCount  = 4
	changesAsked    = 3 * nextStepsCount
	nextStepsBudget = 2 * time.Minute
)

// nextStepsItem is the visible gallery item next-steps suggests changes to, and the key its
// suggestions are kept under.
func (s *Service) nextStepsItem(ctx context.Context, a accounts.Account, input Input) (items.Media, savedKey, error) {
	if input.MediaID < 1 || input.Mode != "" && input.Mode != rewriting.ActionEdit && input.Mode != rewriting.ActionRecreate && input.Mode != rewriting.ActionAnimate {
		return items.Media{}, savedKey{}, plugin.ErrToolArguments
	}
	item, err := s.Store.Items.Media(ctx, a.ID, input.MediaID)
	if err != nil {
		return items.Media{}, savedKey{}, err
	}
	// A Dream result stays hidden until it is judged, yet its menus are open on the deck.
	if item.Hidden && item.Origin != "dream" || item.Kind != "image" && item.Kind != "video" {
		return items.Media{}, savedKey{}, sql.ErrNoRows
	}
	if item.Kind == "video" && input.Mode != "" && input.Mode != rewriting.ActionAnimate {
		return items.Media{}, savedKey{}, plugin.ErrToolArguments
	}
	return item, savedKey{account: a.ID, media: item.ID, mode: input.Mode}, nil
}

// nextSteps writes fresh next steps for a gallery item. They are written apart from the caller, so
// one that leaves only stops waiting: the item still gets them, and its viewers their event.
func (s *Service) nextSteps(ctx context.Context, a accounts.Account, input Input) (Draft, error) {
	item, key, err := s.nextStepsItem(ctx, a, input)
	if err != nil {
		return Draft{}, err
	}
	key.context = strings.TrimSpace(input.Context)
	type outcome struct {
		draft Draft
		err   error
	}
	done := make(chan outcome, 1)
	s.mu.Lock()
	if s.stopping || s.Context.Err() != nil {
		s.mu.Unlock()
		return Draft{}, ErrStopping
	}
	gen := s.saved.restart(key)
	s.wg.Go(func() {
		// The caller's values, such as who may use which models, still apply; its end doesn't.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), nextStepsBudget)
		defer cancel()
		defer context.AfterFunc(s.Context, cancel)()
		draft, err := s.writeNextSteps(ctx, a, item, key, gen, input.Model, false)
		// The menu keeps what it held when a refresh fails, unless one opened meanwhile to wait for it.
		if latest, wanted := s.saved.finish(key, gen); latest && (err == nil || wanted) {
			s.tellNextSteps(a, item, key, draft, err)
		}
		done <- outcome{draft, err}
	})
	s.mu.Unlock()
	select {
	case out := <-done:
		return out.draft, out.err
	case <-ctx.Done():
		return Draft{}, ctx.Err()
	}
}

// writeNextSteps suggests changes to an item or, in animate mode, what animating an image or
// extending a clip could show, and keeps them for the viewer's menus. When cloudOnly is true (speculative preload),
// it will not fall back onto a local Radiance chat model.
func (s *Service) writeNextSteps(ctx context.Context, a accounts.Account, item items.Media, key savedKey, gen uint64, model string, cloudOnly bool) (Draft, error) {
	ctx, done := asking.WithCall(asking.WithJob(s.WriteFor(ctx, a), "next-steps"))
	defer done()
	combinedContext := s.combineContext(ctx, a.ID, item, key.context)
	steering, unwanted, err := s.Writing(ctx, a.ID, "suggestions", item.Prompt, combinedContext)
	if err != nil {
		return Draft{}, err
	}
	prompt := []rune(strings.TrimSpace(item.Prompt))
	text := string(prompt[:min(16384, len(prompt))])
	if text == "" {
		text = "(none recorded: work from what it shows)"
	}
	var image string
	if item.Kind == "image" && s.Media != nil {
		image, _ = s.Media.ThumbnailURL(item, 1<<20)
	}
	if item.Kind == "video" && key.mode == rewriting.ActionAnimate && s.Media != nil {
		// A clip is continued from the frame it ends on; without it the ideas go by its details.
		image, _ = s.Media.LastFrameURL(ctx, item, 1<<20)
	}
	// On refresh, move away from what the menus last offered.
	s.recall(ctx, key)
	before, _ := s.saved.get(key)
	labels := func(list []NextStep) []string {
		out := make([]string, len(list))
		for i, step := range list {
			out[i] = step.Label
		}
		return out
	}
	offered, count := before.Steps, nextStepsCount
	var motion *motionAsk
	if key.mode == rewriting.ActionAnimate {
		motion = s.motionAsk(ctx, a, key, item)
		offered, count = motion.shown, motionIdeasCount
	}
	build := func(seeing bool) string {
		return nextStepsInstruction(item, key.mode, motion, seeing, combinedContext) + prompts.Offered(labels(offered)) + steering
	}
	list, err := s.suggestNext(ctx, a, model, build, unwanted, text, image, motion, cloudOnly)
	if err != nil {
		return Draft{}, err
	}
	if list, err = s.spread(ctx, a, "suggestions", item.Kind, item.Prompt, list, offered, count, cloudOnly); err != nil {
		return Draft{}, err
	}
	var draft Draft
	if motion != nil {
		draft.Motion = list
	} else {
		draft.Steps = list
	}
	s.keep(ctx, key, draft, gen, steadyContext(combinedContext))
	return draft, nil
}

// menuReply is a writer's ideas for a menu, with those of them and of its earlier replies that can be offered.
type menuReply struct {
	Steps  []NextStep
	Motion []motionIdea
	list   []NextStep
}

// Usable has the ideas a first reply held stand when asking for more fails.
func (r menuReply) Usable() bool { return len(r.list) > 0 }

// suggestNext asks a text model for the ideas one menu's next steps are chosen from (spread):
// motion ideas, asked for once more when they are too few to fill it, or changes where motion is nil. One that
// reads images sees the item, so its suggestions follow what actually rendered. A preload keeps to the cloud,
// but where the away model writes, which may load.
func (s *Service) suggestNext(ctx context.Context, a accounts.Account, model string, instruction func(seeing bool) string, unwanted func(string) string, text, image string, motion *motionAsk, cloudOnly bool) ([]NextStep, error) {
	var ideas []motionIdea
	asked := false
	request := choosing.Request{Blind: prompts.Written(a, instruction(false), text), Preferred: model, CloudFirst: true, CloudOnly: cloudOnly && !s.away(ctx)}
	if image != "" {
		request.Seeing = prompts.Written(a, instruction(true), text)
		request.Seeing[1].Images = []string{image}
	}
	reply, err := choosing.InOrder(ctx, s.Texts(), a, request, func(parsed *menuReply) string {
		if motion != nil {
			ideas = append(ideas, slices.DeleteFunc(parsed.Motion, func(i motionIdea) bool { return unwanted(i.step().words()) != "" })...)
			if parsed.list = motion.keep(ideas); len(parsed.list) < motionIdeasCount && !asked {
				asked = true
				return motion.more(len(parsed.list))
			}
		} else {
			parsed.list = steps(parsed.Steps, unwanted)
		}
		if len(parsed.list) == 0 {
			return "Your reply held no usable ideas."
		}
		return ""
	})
	return reply.list, err
}

type NextStepsQuery struct {
	Context     string `json:"-" query:"context"`
	Mode        string `json:"-" query:"mode"`
	Speculative string `json:"-" query:"speculative"`
}

// NextStepsAnswer is an item's saved next steps, or that they are being written or were skipped.
type NextStepsAnswer struct{}

func (NextStepsAnswer) TypeScript() string { return "AssistantDraft | { status: string }" }

// ServeNextSteps answers the viewer's menus for an item with its saved next steps. Without them it
// starts writing them and answers 202 at once, and a "next-steps" event brings them, so the viewer
// can ask ahead as it opens the item without waiting on the model. A speculative ask, made as an
// item merely shows, uses only the cloud assistant, so swiping never loads a Radiance chat model.
// Saved ones Taste has since ruled out are left out, and written again once none is left.
func (s *Service) ServeNextSteps(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	id, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	if !a.Access.Features["promptAssistant"] {
		respond(w, accounts.FeatureError("promptAssistant"))
		return
	}
	extraContext := strings.TrimSpace(r.URL.Query().Get("context"))
	if len(extraContext) > 2000 {
		respond(w, plugin.ErrToolArguments)
		return
	}
	item, key, err := s.nextStepsItem(r.Context(), a, Input{MediaID: id, Mode: rewriting.Action(r.URL.Query().Get("mode"))})
	if !respond(w, err) {
		return
	}
	key.context = extraContext
	s.recall(r.Context(), key)
	direction := sync.OnceValue(func() string { return s.combineContext(r.Context(), a.ID, item, key.context) })
	if draft, ok := s.saved.current(key, func() uint64 { return steadyContext(direction()) }); ok {
		draft, stands, err := s.standing(r.Context(), a.ID, draft, item.Prompt, direction())
		if !respond(w, err) {
			return
		}
		if stands {
			plugin.JSON(w, 200, draft)
			return
		}
	}
	speculative := r.URL.Query().Get("speculative") != ""
	out := s.Assistant.CloudOut(s.WriteFor(r.Context(), a))
	if speculative && out {
		plugin.JSON(w, 202, map[string]string{"status": "skipped"})
		return
	}
	if out {
		if _, err := s.Texts().LocalModel(r.Context(), a, ""); !respond(w, err) {
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		plugin.Problem(w, 503, "Studio is stopping")
		return
	}
	if gen, ok := s.saved.start(key); ok {
		s.wg.Go(func() { s.backgroundNextSteps(a, item, key, gen, speculative, false) })
	} else if !speculative {
		s.saved.want(key)
	}
	plugin.JSON(w, 202, map[string]string{"status": "writing"})
}

// nextStepsWritten is an item's next steps for a mode, or why Studio could not write them.
type nextStepsWritten struct {
	MediaID int64 `json:"mediaId"`
	// Mode is the mode the viewer asked with: "" when none narrows them.
	Mode    string     `json:"mode"`
	Context string     `json:"context,omitempty"`
	Steps   []NextStep `json:"steps,omitempty"`
	Motion  []NextStep `json:"motion,omitempty"`
	Error   string     `json:"error,omitempty"`
	// Retry says no model could write them yet, so asking again shortly may.
	Retry bool `json:"retry,omitempty"`
}

// backgroundNextSteps writes an item's next steps apart from the request that asked for them, and
// tells the account's viewers. Speculative preloads use cloudOnly and stay silent on failure,
// unless a menu asked meanwhile, which then has them written as any other ask would. Only
// post-job background warming sets WithBackground, so swiping the viewer never loads an away model.
func (s *Service) backgroundNextSteps(a accounts.Account, item items.Media, key savedKey, gen uint64, preload, background bool) {
	ctx, cancel := context.WithTimeout(s.Context, nextStepsBudget)
	if background {
		ctx = radiance.WithBackground(ctx)
	}
	draft, err := s.writeNextSteps(ctx, a, item, key, gen, "", preload)
	cancel()
	latest, wanted := s.saved.finish(key, gen)
	if preload && err != nil && wanted {
		if gen, ok := s.saved.start(key); ok {
			s.backgroundNextSteps(a, item, key, gen, false, false)
		}
		return
	}
	if !latest || (preload && err != nil) {
		return
	}
	s.tellNextSteps(a, item, key, draft, err)
}

// tellNextSteps brings the account's viewers an item's next steps, or why Studio could not write them.
func (s *Service) tellNextSteps(a accounts.Account, item items.Media, key savedKey, draft Draft, err error) {
	event := nextStepsWritten{MediaID: item.ID, Mode: string(key.mode), Context: key.context, Steps: draft.Steps, Motion: draft.Motion}
	switch {
	case errors.Is(err, choosing.ErrUnavailable):
		event.Error, event.Retry = err.Error(), true
	case err != nil:
		slog.Warn("Studio could not write next steps", "media", item.ID, "error", err)
		event.Error = "Studio could not write these suggestions"
	}
	nextStepsReady.Publish(s.Publish, a.ID, event)
}

// PreloadNextSteps warms the Animate menu's ideas for a new image, or the Recreate menu's for a
// new video, from Chat or the composer as soon as it is saved, using the cloud assistant with
// bounded concurrency so menus open immediately without competing with local generation models.
// Dream's cards warm as they reach the top of the deck instead.
func (s *Service) PreloadNextSteps(account int64, payload any) {
	item, ok := payload.(items.Media)
	if !ok || item.ID < 1 || (item.Kind != "image" && item.Kind != "video") || item.Hidden || item.Origin != "chat" && item.Origin != provenance.OriginComposer {
		return
	}
	if strings.TrimSpace(item.Prompt) == "" && strings.TrimSpace(item.Caption) == "" {
		return
	}
	// A preload writes with the cloud model, or the away model while nobody is here.
	writes := func() bool { return !s.Assistant.CloudOut(s.Context) || s.away(radiance.WithBackground(s.Context)) }
	if s.Assistant == nil || !writes() || s.Connected == nil || !s.Connected(account) {
		return
	}
	mode := rewriting.Action("")
	if item.Kind == "image" {
		mode = rewriting.ActionAnimate
	}
	s.mu.Lock()
	if s.stopping || s.Context.Err() != nil {
		s.mu.Unlock()
		return
	}
	// Non-blocking slot acquisition prevents large batches (e.g. 20 images) from queueing 20
	// speculative cloud vision calls while still warming single results immediately.
	select {
	case s.preloadSem <- struct{}{}:
	default:
		s.mu.Unlock()
		return
	}
	s.wg.Go(func() {
		defer func() { <-s.preloadSem }()
		a, err := s.Store.Accounts.EnabledAccount(s.Context, account)
		if err != nil || !a.Access.Features["promptAssistant"] {
			return
		}
		key := savedKey{account: a.ID, media: item.ID, mode: mode}
		s.recall(s.Context, key)
		if _, ok := s.saved.get(key); ok {
			return
		}
		if !writes() {
			return
		}
		if gen, started := s.saved.start(key); started {
			s.backgroundNextSteps(a, item, key, gen, true, true)
		}
	})
	s.mu.Unlock()
}

func nextStepsInstruction(item items.Media, mode rewriting.Action, motion *motionAsk, seeing bool, extraContext string) string {
	lead := "You suggest changes to a finished " + item.Kind + " a person made in a media studio, drawn from its details below, including what it shows and its tags, and its prompt (the user message)."
	switch {
	case seeing && item.Kind == "video":
		lead = "You suggest what happens next in a finished video a person made in a media studio. The attached picture is the frame it ends on: go by what you see in it, with the video's details and prompt (the user message) as extra context."
	case seeing:
		lead = "You suggest changes to the attached finished " + item.Kind + " a person made in a media studio. Go by what you see in it, with its details and prompt (the user message) as extra context."
	}
	parts := []string{lead}
	add := func(text string) { parts = append(parts, text) }
	// What every menu of an item shares comes first, so it stays cached from one to the next.
	details := []string{"Model: " + cmp.Or(item.Model, "unknown")}
	if item.Width > 0 && item.Height > 0 {
		details = append(details, fmt.Sprintf("Size: %d × %d", item.Width, item.Height))
	}
	if item.Title != "" {
		details = append(details, "Title: "+prompts.MenuText(item.Title, 160))
	}
	if item.Caption != "" {
		details = append(details, "What it shows: "+prompts.MenuText(item.Caption, 600))
	}
	if len(item.Tags) > 0 {
		details = append(details, "Tags: "+prompts.MenuText(strings.Join(item.Tags, ", "), 300))
	}
	add("The " + item.Kind + "'s details, as data:\n" + strings.Join(details, "\n"))
	if extraContext != "" {
		add(strings.TrimPrefix(prompts.ContextLead, "\n") + extraContext)
	}
	switch {
	case motion != nil:
		// The motion ideas below are the whole reply.
	case item.Kind == "video":
		add("Suggest twelve contrasting ways to remake this clip, each grown from what is already in it and in its own register, with the same people, outfits and setting. Studio shows the person the four that differ most.")
	default:
		add("Suggest twelve changes the person will want to click at once, with the subject's identity kept. " + specificChanges)
		switch mode {
		case rewriting.ActionEdit:
			add("Every idea is an edit of this very image that keeps its framing and its place; leave reframing and new locations to Recreate.")
		case rewriting.ActionRecreate:
			add("Every idea makes the picture anew, taking its recognizable subject somewhere distinctly different.")
		default:
			add("Mix edits that keep the composition with recreations that reimagine the scene.")
		}
	}
	format := `{"steps": [{"label": "<label>", "brief": "<short brief>", "request": "<the change>"}]}`
	if motion != nil {
		add(menuItems + "\n" + motion.instruction())
		format = `{"motion": [{"label": "<label>", "brief": "<short brief>", "beats": ["<what happens>", "<what that causes>"], "camera": "<camera move>"}]}`
	} else {
		add(menuItems + " Each request is one sentence of 14 to 35 words saying what visibly changes; Studio writes the full prompt when the person chooses one.")
	}
	add("Reply with JSON only: " + format + ".")
	return strings.Join(parts, "\n")
}
