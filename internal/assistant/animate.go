package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/library/guides"
	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/wording"
)

const recentMotionCount = 10

// customTheme lets the person's instruction decide what happens.
const customTheme = "custom"

// directedTheme leads the person's own instruction.
const directedTheme = "Custom: the person's instruction. What it says happens does, with what is in the frame, bringing in only what it names, and the beats, camera and any sound are built around it. Where it only says how the clip is filmed or heard, what happens is yours to choose.\nInstruction: "

const maxModifiers = 3

// AnimateInput turns gallery items into videos: an image becomes the opening frame and a video is
// extended from its last frame. Prompt skips the writer with a reviewed prompt for one item.
type AnimateInput struct {
	IDs             []int64  `json:"ids"`
	Model           string   `json:"model,omitempty"`
	GenerationModel string   `json:"generationModel"`
	Theme           string   `json:"theme,omitempty"`
	Instruction     string   `json:"instruction,omitempty"`
	Modifiers       []string `json:"modifiers,omitempty"`
	Seconds         float64  `json:"seconds,omitempty"`
	Prompt          string   `json:"prompt,omitempty"`
	// Steps are those that led to a reviewed Prompt.
	Steps provenance.PromptHistory `json:"steps,omitempty"`
	// Context is the person's direction for the item, alongside any theme or instruction; Studio
	// adds the item's own origin context itself.
	Context string `json:"context,omitempty"`
	// Trail is the Iterate trail the clips join, kept as their origin reference.
	Trail string `json:"trail,omitempty"`
	// Switched marks a GenerationModel picked in place of a default Radiance no longer serves.
	Switched bool `json:"-"`
	// Count is how many videos each item makes; one when unset.
	Count int `json:"count,omitempty"`
	// LoRAs run the clips.
	LoRAs []provenance.LoRA `json:"loras,omitempty"`
}

type motionDraft struct {
	ID     int64  `json:"id"`
	Prompt string `json:"prompt,omitempty"`
	// Steps are those from the clip's idea to its prompt, for Prompt History.
	Steps provenance.PromptHistory `json:"steps,omitempty"`
	// Summary names the approach Pick for Me chose.
	Summary string `json:"summary,omitempty"`
	// Writer is the text model that wrote the prompt.
	Writer string `json:"writer,omitempty"`
	// Error says why Studio couldn't write or queue this item; the others still run.
	Error string `json:"error,omitempty"`
}

type animateResult struct {
	Prompts []motionDraft `json:"prompts"`
	Jobs    []jobs.Job    `json:"jobs"`
}

// maxTakes is the most different prompts one item's clips get; more clips than that share them.
const maxTakes = 8

// motionWriters bounds how many motion prompts one request writes at once.
const motionWriters = 4

// animateBrief is the motion writer's brief for a request's items, and the chat model that writes.
type animateBrief struct {
	motion.Brief
	writerModel string
	// choice is a Pick for Me theme's, made for each item (picking), whose brief is then of what it chose, and
	// picked the name of that.
	choice templates.Choice
	picked string
	// images are the item's picture, for a writer that reads it.
	images []string
}

// animatedSeconds is the clip length Animate makes unless the person chose one, as 5 seconds holds
// barely two events.
const animatedSeconds = 8

// clipSeconds is the length an item is animated for: the account's own, else animatedSeconds where
// the model makes it in one go, else the model's usual one, 0 when unknown.
func (s *Service) clipSeconds(ctx context.Context, a accounts.Account, video capability.Set, model string) (float64, error) {
	work, _, err := s.Store.Settings.Work(ctx)
	if err != nil {
		return 0, err
	}
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return 0, err
	}
	if chosen := work.For(prefs).VideoSeconds; chosen > 0 {
		return float64(chosen), nil
	}
	if l := video.Length; l != nil && l.FPS > 0 && animatedSeconds*l.FPS >= float64(l.MinFrames) && animatedSeconds*l.FPS <= float64(l.MaxFrames) {
		return animatedSeconds, nil
	}
	return s.defaultSeconds(ctx, a, model)
}

// defaultSeconds is the clip length a video model makes when a request names none, 0 when unknown.
func (s *Service) defaultSeconds(ctx context.Context, a accounts.Account, model string) (float64, error) {
	prepared, err := s.Queue.Prepare(ctx, a, jobs.Job{Kind: "video", Provider: s.Queue.ProviderOf("video", model), Model: model, Request: json.RawMessage(`{"prompt":"x"}`)})
	if err != nil {
		return 0, err
	}
	var params struct{ Seconds json.Number }
	_ = json.Unmarshal(prepared.Request, &params)
	seconds, _ := params.Seconds.Float64()
	return seconds, nil
}

// clipAction is what making a clip from item is to a template: animating an image, or extending a clip.
func clipAction(item items.Media) string {
	if item.Kind == "video" {
		return templates.ActionExtend
	}
	return templates.ActionAnimate
}

// animateBrief is the brief of a request for its items that action (clipAction) makes clips from, and
// templates.ErrUnknown where its theme isn't for that.
func (s *Service) animateBrief(ctx context.Context, a accounts.Account, models []radiance.Model, input AnimateInput, action string) (animateBrief, error) {
	video, err := s.Generation(ctx, models, input.GenerationModel)
	if err != nil || video.Kind != "video" {
		return animateBrief{}, ErrGeneration
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, input.GenerationModel))
	if err != nil {
		return animateBrief{}, err
	}
	brief := animateBrief{Brief: motion.Brief{Model: input.GenerationModel, Prompting: prompting, Audio: video.Audio, Seconds: input.Seconds, Explicit: a.Access.Features["uncensoredModels"]}, writerModel: input.Model}
	if input.Seconds < 0 || input.Seconds > 60 || len(input.Instruction) > 2000 || len(input.Context) > 2000 || len(input.Modifiers) > maxModifiers {
		return brief, ErrInput
	}
	brief.Context = strings.TrimSpace(input.Context)
	if brief.Seconds == 0 {
		// The writer paces the clip to the length it is made at.
		if brief.Seconds, err = s.clipSeconds(ctx, a, video, input.GenerationModel); err != nil {
			return brief, err
		}
	}
	if input.Prompt != "" {
		return brief, nil
	}
	// The words the person typed or picked, which Never doesn't cover.
	own := []string{input.Instruction, input.Context}
	theme := input.Theme
	if theme == "" && input.Instruction != "" {
		theme = customTheme
	}
	switch theme {
	case "":
		// With neither, the writer finds the scene in the image alone.
	case customTheme:
		if strings.TrimSpace(input.Instruction) == "" {
			return brief, fmt.Errorf("%w: describe what should happen", ErrInput)
		}
		brief.Directed, brief.Theme = true, directedTheme+input.Instruction
	default:
		style, err := s.style(ctx, a, "animate", theme)
		if err != nil {
			return brief, err
		}
		if style.Modifier || !style.Allows(action) {
			return brief, templates.ErrUnknown
		}
		if style.Pick {
			if brief.choice, err = style.Choice(ctx, s.Store, a, action, Seeded()); err != nil {
				return brief, err
			}
			break
		}
		brief.Theme = style.Direction()
		brief.Settle(style.Decides())
		if style.Open {
			// Its words name nothing the person asked for, so Never keeps covering them.
			names := make([]string, len(input.LoRAs))
			for i, l := range input.LoRAs {
				names[i] = l.Name
			}
			if brief.LoRAs, err = libraryloras.About(ctx, s.Store, a, names); err != nil {
				return brief, err
			}
		} else {
			own = append(own, style.Instruction)
		}
		if style.Fresh {
			brief.Recent = s.recentMotions(ctx, a.ID)
		}
		if input.Instruction != "" {
			brief.Theme += "\nThe person adds: " + input.Instruction
		}
	}
	var kept []templates.Template
	for i, id := range input.Modifiers {
		if slices.Contains(input.Modifiers[:i], id) {
			continue
		}
		style, err := s.style(ctx, a, "animate", id)
		if errors.Is(err, templates.ErrUnknown) {
			// An account may still have a retired modifier ticked.
			continue
		}
		if err != nil {
			return brief, err
		}
		if !style.Modifier {
			return brief, templates.ErrUnknown
		}
		if slices.ContainsFunc(kept, style.Clashes) || !style.Suits(video) || !style.Allows(action) {
			continue
		}
		kept, own = append(kept, style), append(own, style.Instruction)
		brief.Modifiers = append(brief.Modifiers, style.Instruction)
		brief.Settle(style.Decides())
	}
	if err := s.steerMotion(ctx, a, &brief.Brief, own...); err != nil {
		return brief, err
	}
	brief.Fresh = true
	brief.Guides, err = s.Guides(ctx, a, models, input.GenerationModel)
	return brief, err
}

// picking makes a Pick for Me theme's choice for the item b opens on, and is the brief of that theme as though the
// person had picked it.
func (s *Service) picking(ctx context.Context, a accounts.Account, models []radiance.Model, input AnimateInput, b animateBrief) (animateBrief, error) {
	theme, err := s.pick(ctx, a, b.writerModel, b.choice, *b.Opening, prompts.Lines(b.Context, input.Instruction), b.images)
	if err != nil {
		return b, err
	}
	input.Theme = theme.ID
	picked, err := s.animateBrief(ctx, a, models, input, clipAction(*b.Opening))
	picked.picked = theme.Name
	return picked, err
}

// steerMotion gives a brief the person's taste, where Never doesn't cover the words in own.
func (s *Service) steerMotion(ctx context.Context, a accounts.Account, brief *motion.Brief, own ...string) error {
	if !s.On("taste") {
		return nil
	}
	steering, err := s.Taste().Steering(ctx, a.ID, "writing")
	if err != nil {
		return err
	}
	steering = steering.Allowing(own...)
	brief.Taste = steering.Sampled(Seeded(), SampledTaste).Lines()
	brief.Never = steering.Phrases()
	if !steering.On {
		return nil
	}
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		notes, err := s.Taste().Notes(ctx, tx, a.ID, 5)
		for _, n := range notes {
			brief.Taste = append(brief.Taste, "Their note: "+n.Text)
		}
		return err
	})
}

// combineContext merges automatic origin context with any explicit UI or user direction.
func (s *Service) combineContext(ctx context.Context, account int64, item items.Media, explicit string) string {
	explicit = strings.TrimSpace(explicit)
	origin := s.ItemContext(ctx, account, item)
	// When an image was generated as the recreated opening frame of a reference video, feed the
	// cached video description so Animate recreates the original clip's motion, camera and pacing.
	if item.Kind == "image" && item.ParentID != nil {
		if parent, err := s.Store.Items.Media(ctx, account, *item.ParentID); err == nil && parent.Kind == "video" {
			if desc, _, err := s.recreation(ctx, parent.ID, ""); err == nil && strings.TrimSpace(desc) != "" {
				cue := "Recreate the motion, camera movement, pacing and mood of this reference clip:\n" + strings.TrimSpace(desc)
				if origin == "" {
					origin = cue
				} else {
					origin = origin + "\n" + cue
				}
			}
		}
	}
	switch {
	case origin == "":
		return explicit
	case explicit == "":
		return origin
	case strings.Contains(explicit, origin):
		return explicit
	default:
		return origin + "\n" + explicit
	}
}

// recentMotions returns action summaries of the account's latest videos, which a menu's motion ideas
// and Surprise Me keep apart from.
func (s *Service) recentMotions(ctx context.Context, account int64) []string {
	var out []string
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx,
			`SELECT prompt FROM media WHERE account_id=? AND kind='video' AND deleted_at IS NULL AND trim(prompt)<>''
			 ORDER BY id DESC LIMIT ?`, account, recentMotionCount)
		if err != nil {
			return err
		}
		_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
			var prompt string
			err = rows.Scan(&prompt)
			if preview := motion.ActionPreview(prompt); preview != "" {
				out = append(out, preview)
			}
			return none, err
		})
		return err
	}); err != nil && ctx.Err() == nil {
		slog.Warn("read the latest videos' motions", "account", account, "error", err)
	}
	return out
}

// openOn is ctx and the brief for a clip that opens on item, with its context and, for a writer that
// reads images, its picture.
func (s *Service) openOn(ctx context.Context, a accounts.Account, b animateBrief, item items.Media) (context.Context, animateBrief) {
	ctx = asking.WithUncensored(s.Texts().Naming(asking.WithJob(ctx, "motion"), a, b.writerModel), a.Access.Features["uncensoredModels"])
	b.Opening = &item
	b.Context = s.combineContext(ctx, a.ID, item, b.Context)
	b.Never = slices.DeleteFunc(slices.Clone(b.Never), func(phrase string) bool {
		return taste.Unwanted(item.Prompt, []string{phrase}) != ""
	})
	if s.Media == nil {
		return ctx, b
	}
	if m, err := s.Texts().Model(ctx, a, b.writerModel); err == nil && m.Capabilities.ImageInput {
		// A clip is continued from the frame it ends on.
		picture := func() (string, error) { return s.Media.ThumbnailURL(item, 1<<20) }
		if item.Kind == "video" {
			picture = func() (string, error) { return s.Media.LastFrameURL(ctx, item, 2<<20) }
		}
		if image, err := picture(); err == nil && image != "" {
			b.Seeing, b.images = true, []string{image}
		}
	}
	return ctx, b
}

// clipIdeas chooses what n clips of the brief show (package ideas), apart from beside, the ideas of
// others made at once. A single clip the person directs needs none, unless its writer finds that their
// words leave what happens open (motion.Written.Open).
func (s *Service) clipIdeas(ctx context.Context, a accounts.Account, b animateBrief, n int, beside []string) (ideas.Plan, error) {
	if b.Directed && n == 1 {
		return ideas.Plan{}, nil
	}
	base, err := s.IdeasBrief(ctx, a, "writing", "video", b.Theme, b.Context, b.Opening.Prompt)
	if err != nil {
		return ideas.Plan{}, err
	}
	base = b.Ideas(base)
	base.Beside, base.Images = append(base.Beside, beside...), b.images
	base.Unwanted = func(text string) string { return taste.Unwanted(text, b.Never) }
	return s.IdeasBy(ctx, a, b.writerModel).Choose(ctx, base, n)
}

// writeMotion writes the prompt of a clip that openOn readied.
func (s *Service) writeMotion(ctx context.Context, a accounts.Account, b animateBrief) (motion.Written, error) {
	item := *b.Opening
	messages := b.Messages()
	messages[1].Images = b.images
	written, err := choosing.WriteAs(ctx, s.Texts(), a, b.writerModel, messages, func(w *motion.Written) string {
		problem := b.Check(w)
		if w.Usable() && item.Kind == "video" && item.Prompt != "" {
			const repeats = "Your prompt repeats the previous clip's action; advance from the final frame into a new beat and camera move instead of replaying it."
			got, prev := h3.Descriptive(w.Prompt), h3.Descriptive(item.Prompt)
			if strings.EqualFold(strings.Join(strings.Fields(got), " "), strings.Join(strings.Fields(prev), " ")) {
				return w.Refuse(repeats)
			}
			if wording.Overlap(got, prev, "") >= wording.Repeating {
				problem = w.Fault(problem, repeats)
			}
		}
		return problem
	})
	return written, err
}

// wantedMotion refuses what an assistant wrote of a clip where it names what Taste never includes, but for what
// the prompts of the items it opens on name already.
func (s *Service) wantedMotion(ctx context.Context, a accounts.Account, opening []items.Media, written string) error {
	if !s.On("taste") || strings.TrimSpace(written) == "" || generation.Typed(ctx) {
		return nil
	}
	never, _, err := s.Taste().Broken(ctx, a.ID, h3.Descriptive(written))
	if err != nil {
		return err
	}
	never = slices.DeleteFunc(never, func(phrase string) bool {
		return slices.ContainsFunc(opening, func(item items.Media) bool { return taste.Unwanted(item.Prompt, []string{phrase}) != "" })
	})
	if len(never) == 0 {
		return nil
	}
	quoted := make([]string, len(never))
	for i, phrase := range never {
		quoted[i] = `"` + phrase + `"`
	}
	return plugin.Ruled{Rule: "taste", Err: plugin.ToolError{Message: "Your taste never includes " + strings.Join(quoted, ", ") + "; rewrite the prompt without them"}}
}

// Animate writes a motion prompt for each item, unless one was reviewed, and queues the videos
// in one batch. With run false it only writes the prompts for review.
func (s *Service) Animate(ctx context.Context, a accounts.Account, input AnimateInput, run bool) (animateResult, error) {
	result := animateResult{Prompts: []motionDraft{}, Jobs: []jobs.Job{}}
	if !items.ValidSelection(input.IDs) || len(input.IDs) > jobrequest.MaxReuse || len(input.Prompt) > 16384 || len(input.Trail) > 64 ||
		input.Prompt != "" && len(input.IDs) != 1 || input.Count < 0 || input.Count > settings.MaxImageCount {
		return result, ErrInput
	}
	if input.Prompt == "" && !a.Access.Features["promptAssistant"] {
		return result, accounts.FeatureError("promptAssistant")
	}
	found, err := s.Store.Items.MediaByID(ctx, a.ID, input.IDs)
	if err != nil {
		return result, err
	}
	items := make([]items.Media, 0, len(input.IDs))
	for _, id := range input.IDs {
		item, ok := found[id]
		if !ok {
			return result, sql.ErrNoRows
		}
		if item.Kind != "image" && item.Kind != "video" {
			return result, ErrInput
		}
		items = append(items, item)
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return result, err
	}
	if err := s.wantedMotion(ctx, a, items, input.Prompt+"\n"+input.Instruction); err != nil {
		return result, err
	}
	// A raw prose prompt sent to a model with a format of its own (for example from Chat's animate
	// tool) goes through the motion writer as a custom direction; one already in that format stays.
	if input.Prompt != "" && a.Access.Features["promptAssistant"] {
		prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, input.GenerationModel))
		if err != nil {
			return result, err
		}
		if motion.Structured(prompting) && !motion.Adapted(input.Prompt, prompting) {
			if input.Model == "" {
				if writer, wErr := s.Texts().TextModel(ctx, a, ""); wErr == nil {
					input.Model = writer
				}
			}
			if input.Model != "" {
				input.Theme, input.Instruction, input.Prompt = customTheme, input.Prompt, ""
			}
		}
	}
	// Images and clips each have a brief of their own, and a template for only one of them fails the other's
	// items alone.
	briefs, unsuited := map[string]animateBrief{}, map[string]bool{}
	for _, item := range items {
		action := clipAction(item)
		if _, ok := briefs[action]; ok || unsuited[action] {
			continue
		}
		brief, err := s.animateBrief(ctx, a, models, input, action)
		switch {
		case errors.Is(err, templates.ErrUnknown):
			unsuited[action] = true
		case err != nil:
			return result, err
		default:
			briefs[action] = brief
		}
	}
	if len(briefs) == 0 {
		return result, templates.ErrUnknown
	}
	if input.Prompt == "" {
		if _, err := s.Texts().Model(ctx, a, input.Model); err != nil {
			return result, err
		}
	}
	guide, err := guides.Name(ctx, s.Store, a, radiance.Kin(models, input.GenerationModel))
	if err != nil {
		return result, err
	}
	direction, err := s.direction(ctx, a, input)
	if err != nil {
		return result, err
	}
	said := func(parts ...string) string {
		return strings.Join(slices.DeleteFunc(parts, func(text string) bool { return text == "" }), " · ")
	}
	detail := said(direction, guide)
	// Each clip gets an idea and prompt of its own, so several of one picture differ as much as those
	// of several pictures, up to maxTakes; a prompt someone reviewed makes them all.
	takes := 1
	if run && input.Prompt == "" {
		takes = min(maxTakes, max(1, input.Count))
	}
	result.Prompts = make([]motionDraft, len(items)*takes)
	slots := make(chan struct{}, motionWriters)
	// told are the ideas chosen so far, which the items after them keep apart from.
	var told []string
	var mu sync.Mutex
	var wg sync.WaitGroup
	for n, item := range items {
		drafts := result.Prompts[n*takes : (n+1)*takes]
		for i := range drafts {
			drafts[i] = motionDraft{ID: item.ID}
		}
		brief, ok := briefs[clipAction(item)]
		if !ok {
			for i := range drafts {
				drafts[i].Error = templates.ErrUnknown.Error()
			}
			continue
		}
		if input.Prompt != "" {
			itemBrief := brief
			itemBrief.Opening = &item
			drafts[0].Prompt = itemBrief.Finish(input.Prompt)
			continue
		}
		failed := func(draft *motionDraft, err error) {
			slog.Warn("Studio could not write a motion prompt", "media", item.ID, "model", brief.writerModel, "error", err)
			draft.Error = "Studio couldn't write this motion prompt"
			if refused, ok := errors.AsType[*radiance.HTTPError](err); ok {
				draft.Error = Because(draft.Error, refused.Message)
			}
		}
		wg.Go(func() {
			slots <- struct{}{}
			clean := ctx
			ctx, itemBrief := s.openOn(clean, a, brief, item)
			var plan ideas.Plan
			var err error
			detail := detail
			if itemBrief.choice.Open() {
				var picked animateBrief
				if picked, err = s.picking(ctx, a, models, input, itemBrief); err == nil {
					ctx, itemBrief = s.openOn(clean, a, picked, item)
					// What they typed is named beside what was chosen for it.
					typed := detail
					if input.Instruction == "" {
						typed = guide
					}
					detail = said(picked.picked, typed)
				}
			}
			mu.Lock()
			beside := slices.Clone(told)
			mu.Unlock()
			if err == nil {
				plan, err = s.clipIdeas(ctx, a, itemBrief, takes, beside)
			}
			mu.Lock()
			told = append(told, plan.Ideas...)
			mu.Unlock()
			<-slots
			if err != nil {
				for i := range drafts {
					failed(&drafts[i], err)
				}
				return
			}
			for i := range drafts {
				draft, takeBrief := &drafts[i], itemBrief
				if len(plan.Ideas) > 0 {
					// Clips beyond the ideas that could be used are other tellings of them.
					at := i % len(plan.Ideas)
					takeBrief.Concept = plan.Ideas[at]
					draft.Steps = provenance.PromptHistory{plan.Step(at)}
				}
				wg.Go(func() {
					slots <- struct{}{}
					defer func() { <-slots }()
					ctx, writers := asking.WithWriters(ctx)
					written, err := s.writeMotion(ctx, a, takeBrief)
					if err == nil && bool(written.Open) {
						// What happens is open after all, so it is chosen as any other clip's is.
						takeBrief.Directed = false
						mu.Lock()
						beside := slices.Clone(told)
						mu.Unlock()
						var chosen ideas.Plan
						if chosen, err = s.clipIdeas(ctx, a, takeBrief, 1, beside); err == nil && len(chosen.Ideas) > 0 {
							mu.Lock()
							told = append(told, chosen.Ideas...)
							mu.Unlock()
							takeBrief.Concept, draft.Steps = chosen.Ideas[0], provenance.PromptHistory{chosen.Step(0)}
							written, err = s.writeMotion(ctx, a, takeBrief)
						}
					}
					if err != nil {
						failed(draft, err)
						return
					}
					draft.Prompt, draft.Writer = written.Prompt, writers.Last()
					step := provenance.PromptStep{Step: provenance.StepWritten, Model: draft.Writer, Detail: detail, Prompt: draft.Prompt}
					if len(draft.Steps) > 0 {
						written.Note(&draft.Steps[0])
					} else {
						written.Note(&step)
					}
					draft.Steps = draft.Steps.With(step)
					if itemBrief.picked != "" {
						draft.Summary = strings.TrimSuffix(itemBrief.picked+": "+written.Summary, ": ")
					}
				})
			}
		})
	}
	wg.Wait()
	if !run {
		return result, nil
	}
	for n, item := range items {
		// The item's clips are shared among the prompts Studio could write for it.
		drafts := result.Prompts[n*takes : (n+1)*takes]
		var written []*motionDraft
		for i := range drafts {
			if drafts[i].Error == "" {
				written = append(written, &drafts[i])
			}
		}
		clips := max(1, input.Count)
		for i, draft := range written {
			in := jobs.JobInput{Prompt: draft.Prompt, Enhance: enhanceOff}
			if brief := briefs[clipAction(item)]; brief.Seconds > 0 {
				in.Seconds = &brief.Seconds
			}
			in.LoRAs, in.References = input.LoRAs, []provenance.Reference{{ID: item.ID}}
			job := in.Job("video", s.Queue.ProviderOf("video", input.GenerationModel))
			job.Model, job.ParentID, job.Action, job.OriginRef = input.GenerationModel, &item.ID, "animate", input.Trail
			switch {
			case input.Prompt == "":
				job.History = draft.Steps
			case input.Steps.Valid():
				job.History = input.Steps
			}
			if input.Switched {
				job = s.Queue.Switched(job, "", "")
			}
			if err := s.Media.Extend(ctx, a.ID, &job); err != nil {
				draft.Error = "Studio couldn't read the clip's last frame"
				continue
			}
			share := clips / len(written)
			if i < clips%len(written) {
				share++
			}
			for range share {
				result.Jobs = append(result.Jobs, job)
			}
		}
	}
	if len(result.Jobs) == 0 {
		return result, nil
	}
	if err := s.Queue.AdmitBatch(ctx, a, result.Jobs, nil); err != nil {
		return result, err
	}
	return result, nil
}

// direction is what the motion writer was asked for: the person's instruction, else the theme.
func (s *Service) direction(ctx context.Context, a accounts.Account, input AnimateInput) (string, error) {
	if input.Prompt != "" || input.Instruction != "" || input.Theme == "" || input.Theme == customTheme {
		return wording.Truncate(input.Instruction, maxChange), nil
	}
	theme, err := s.style(ctx, a, "animate", input.Theme)
	return theme.Name, err
}

func (s *Service) ServeAnimate(run bool) plugin.Call[AnimateInput, animateResult] {
	return func(ctx context.Context, a accounts.Account, in AnimateInput) (animateResult, error) {
		return s.Animate(ctx, a, in, run)
	}
}
