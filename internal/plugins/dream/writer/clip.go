package writer

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// WriteClip fixes a video card's length and replaces its prompt with a motion prompt a chat model
// writes for its model, as Chat's Animate does, or says why none was written: then any long
// rolling-window seconds override is reset to single-window default. Callers skip one that opens on a
// picture, as the words that picture was made from tell of no motion, or of another view the model cuts to.
func (s *Service) WriteClip(ctx context.Context, a accounts.Account, c *wire.Card, cards map[string]capability.Set, seconds int, longClips string) error {
	w := c.Clip
	in := wire.ReadInputs(c.Inputs)
	if in.Params == nil {
		in.Params = map[string]any{}
	}
	canWrite := s.Assistant != nil && s.Radiance != nil && in.Model != ""
	// One of Dream's own clips is sometimes a long scene; a theme or a continuation
	// decides its clip's length itself. Never roll long without a writer to script its beats.
	if canWrite && w.Theme == "" && !w.Choice.Open() && c.Source != "extend" {
		requests.LongClip(in.Params, cards[in.Model], longClips)
	}
	// The writer paces the clip to the length its jobs then keep.
	requests.ClipSettings(in.Params, cards[in.Model], seconds)
	c.Inputs, _ = json.Marshal(in)
	if !canWrite {
		return choosing.ErrNoModel
	}
	resetLong := func() {
		if had, ok := core.Number(in.Params["seconds"]); ok && had >= motion.LongSeconds {
			delete(in.Params, "seconds")
			requests.ClipSettings(in.Params, cards[in.Model], seconds)
			c.Inputs, _ = json.Marshal(in)
		}
	}
	sourcePrompt := c.Prompt
	brief := motion.Brief{Model: in.Model, Theme: w.Theme, Decided: w.Decided, Talk: w.Talk, Context: w.Context, Scene: c.Prompt, Taste: w.Taste, Never: w.Excluded, Explicit: a.Access.Features["uncensoredModels"]}
	// notes say in Prompt History what the clip was written without, and what was chosen for its picture.
	var notes []string
	brief.Seconds, _ = core.Number(in.Params["seconds"])
	loaded := learn.Names(learn.StackOf(in.Params["loras"]))
	known, about := s.hydrateLoRAAbout(ctx, a, w.Known, append(slices.Clone(loaded), learn.Names(w.Offered)...))
	brief.LoRAs, brief.OfferedLoRAs = described(loaded, about), described(learn.Names(w.Offered), about)
	brief.Approach, brief.Strengths = w.Approach, s.strengths(ctx, a, in.Model)
	for _, name := range loaded {
		if l := known.Of(name); l.Leads() {
			brief.LeadLoRAs = append(brief.LeadLoRAs, name)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Dream's motion writer could not read Radiance's models; the clip keeps its prompt", "error", err)
		resetLong()
		return err
	}
	if brief.Prompting, err = s.Store.Models.Prompting(ctx, radiance.Kin(models, in.Model)); err != nil {
		slog.Warn("Dream's motion writer could not read the model's prompt format; the clip keeps its prompt", "model", in.Model, "error", err)
		resetLong()
		return err
	}
	if brief.Audio, err = s.hasSound(ctx, models, in.Model); err != nil {
		slog.Warn("Dream's motion writer could not read the model's card; the clip keeps its prompt", "model", in.Model, "error", err)
		resetLong()
		return err
	}
	if brief.Guides, err = guides.Texts(ctx, s.Store, a, radiance.Kin(models, in.Model)); err != nil {
		slog.Warn("Dream's motion writer could not read the model's prompting guide", "model", in.Model, "error", err)
		notes = append(notes, "Written without the model's prompting guide, which couldn't be read")
	}
	if w.Opening != 0 {
		item, err := s.Store.Items.Media(ctx, a.ID, w.Opening)
		if err != nil {
			slog.Warn("Dream's motion writer could not read the clip's picture; the clip keeps its prompt", "media", w.Opening, "error", err)
			resetLong()
			return err
		}
		brief.Opening = &item
	}
	var pictures []string
	if picture := s.framePicture(ctx, brief.Opening); picture != "" {
		pictures = []string{picture}
	}
	if brief.Opening != nil {
		from := *brief.Opening
		if ctxText := s.ItemContext(ctx, a.ID, from); ctxText != "" {
			brief.ChatLed = plugin.ChatLed(ctxText)
			if brief.Context == "" {
				brief.Context = ctxText
			} else if !strings.Contains(brief.Context, ctxText) {
				brief.Context = ctxText + "\n" + brief.Context
			}
		}
	}
	guide, err := guides.Name(ctx, s.Store, a, radiance.Kin(models, in.Model))
	if err != nil {
		resetLong()
		return err
	}
	brief.Fresh = true
	if w.Choice.Open() && brief.Opening != nil {
		var theme templates.Template
		theme, pictures, err = s.pick(ctx, a, models, w.Choice, brief, pictures)
		if err != nil {
			slog.Warn("Dream could not choose what suits the clip's picture", "error", err)
			resetLong()
			return err
		}
		brief.Theme = theme.Direction()
		brief.Settle(theme.Decides())
		notes = append(notes, "Pick for Me chose "+theme.Name)
	}
	if w.Modifiers.Open() && brief.Opening != nil {
		var modifier templates.Template
		modifier, pictures, err = s.pick(ctx, a, models, w.Modifiers, brief, pictures)
		switch {
		case ctx.Err() != nil:
			resetLong()
			return ctx.Err()
		case err != nil:
			// A clip needs no modifier, so it goes on without one.
			slog.Warn("Dream could not choose a modifier for the clip", "error", err)
			notes = append(notes, "Written without a modifier, as none could be chosen")
		case modifier.Instruction == "":
			notes = append(notes, "Dream chose no modifier")
		default:
			brief.Modifiers = []string{modifier.Instruction}
			brief.Settle(modifier.Decides())
			notes = append(notes, "Dream chose the "+modifier.Name+" modifier")
		}
	}
	// A slow vision model leaves the text writer part of the wait, and once it fails the text writer
	// takes the rest of the calls, so the clip still gets its motion.
	if len(in.Ideas) == 0 {
		// A new idea's clip opens on the idea it was chosen for already.
		base, err := s.ideasBrief(ctx, a, "video", w.Excluded)
		if err == nil {
			in.Ideas, pictures, err = s.clipIdea(ctx, a, models, brief, base, pictures)
		}
		if err != nil {
			slog.Warn("Dream could not come up with what the clip shows", "source", c.Source, "error", err)
			resetLong()
			return err
		}
	}
	brief.Concept, in.Guides = in.Ideas[0].Prompt, []string{guide}
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if len(pictures) > 0 {
			seen := brief
			seen.Seeing = true
			looked := seen.Messages()
			looked[1].Images = pictures
			if len(messages) > 2 {
				looked = append(looked, messages[2:]...)
			}
			looking, cancel := context.WithTimeout(ctx, WriterWait/2)
			reply, err := s.Assistant.AnswerSeeing(s.Writing(looking, a), s.Radiance, models, looked)
			cancel()
			if err == nil || asking.Declined("", err) {
				return reply, err
			}
			if !errors.Is(err, choosing.ErrNoModel) {
				slog.Warn("Dream's vision writer failed; falling back to text writer", "error", err)
			}
			pictures, notes = nil, append(notes, unseen)
		}
		return s.WriterReply(ctx, a, models, messages)
	}
	written, err := asking.Write(asking.WithJob(ctx, "motion"), brief.Messages(), ask, func(written *motion.Written) string {
		problem := brief.Check(written)
		if written.Usable() && c.Source == "extend" {
			const repeats = "Your prompt repeats the previous clip's prompt; continue from where it ended with a new beat and fresh camera move instead of replaying it."
			got, prev := h3.Descriptive(written.Prompt), h3.Descriptive(sourcePrompt)
			if core.Normalised(got) == core.Normalised(prev) {
				return written.Refuse(repeats)
			}
			if wording.Overlap(got, prev, "") >= wording.Repeating {
				problem = written.Fault(problem, repeats)
			}
		}
		if !written.Usable() {
			return problem
		}
		given := sourcePrompt + " " + w.Context
		if brief.Opening != nil {
			given += " " + brief.Opening.Caption
		}
		if i := slices.IndexFunc(w.Avoided, func(phrase string) bool {
			return core.Excluded(written.Prompt, []string{phrase}) && !core.Excluded(given, []string{phrase})
		}); i >= 0 {
			return written.Refuse(`Your prompt includes "` + w.Avoided[i] + `", which their taste dislikes; rewrite it without that.`)
		}
		return problem
	})
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's motion writer failed; skipping static animate fallback", "source", c.Source, "error", err)
		}
		resetLong()
		return err
	}
	c.Prompt = core.TrimPrompt(written.Prompt)
	written.Note(&in.Ideas[0])
	for _, note := range notes {
		if !strings.Contains(in.Ideas[0].Detail, note) {
			in.Ideas[0].Detail = strings.TrimPrefix(in.Ideas[0].Detail+" · "+note, " · ")
		}
	}
	if stack := chosen(w.Offered, known, written.LoRAs, written.Prompt); len(stack) > 0 {
		in.Params["loras"] = stack
		if c.Source == "animate" {
			with := " with the " + known.Name(stack[0].Name) + " LoRA"
			if len(stack) == 2 {
				with = " with the " + known.Name(stack[0].Name) + " and " + known.Name(stack[1].Name) + " LoRAs"
			}
			// A card written again, as after a retry, names only the LoRAs it runs with now.
			reason, _, _ := strings.Cut(c.Reason, " with the ")
			c.Reason = reason + with
		}
	}
	c.Inputs, _ = json.Marshal(in)
	return nil
}

// WriteRemasterPrompt adapts a remastered clip's prompt when it crosses video model families (for
// example LTX or Grok prose moving onto MiniMax H3, or H3 sections moving onto LTX).
func (s *Service) WriteRemasterPrompt(ctx context.Context, a accounts.Account, c *wire.Card, sourceModel string, never []string) error {
	if s.Assistant == nil || s.Radiance == nil {
		return nil
	}
	var in wire.Inputs
	if json.Unmarshal(c.Inputs, &in) != nil || in.Model == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	target, source := radiance.Kin(models, in.Model), radiance.Kin(models, sourceModel)
	prompting, err := s.Store.Models.Prompting(ctx, target)
	if err != nil {
		return err
	}
	if motion.Adapted(c.Prompt, prompting) && source[0] == target[0] {
		return nil
	}
	guides, err := guides.Texts(ctx, s.Store, a, target)
	if err != nil {
		slog.Warn("Dream's remaster adapter could not read the model's prompting guide", "model", in.Model, "error", err)
	}
	audio, _ := s.hasSound(ctx, models, in.Model)
	brief := motion.Brief{Model: in.Model, Prompting: prompting, Audio: audio, Guides: guides, Never: never, Explicit: a.Access.Features["uncensoredModels"]}
	if len(in.References) > 0 {
		brief.Opening = &items.Media{Kind: "image"}
	}
	if slices.Contains(in.Roles, "end") {
		brief.Closing = &items.Media{Kind: "image"}
	}
	written, err := write(ctx, s, a, models, brief.Adapt(c.Prompt), brief.CheckAdapted)
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's remaster adapter failed", "model", in.Model, "error", err)
		}
		return err
	}
	c.Prompt = core.TrimPrompt(written.Prompt)
	return nil
}

// clipIdea chooses what a clip shows, with a model that reads images looking at the picture it opens on
// where there is one, and otherwise from what is written of it. A refusal is final, as the motion writer's
// is. It returns the picture for the motion writer, or none once no model could look at it.
func (s *Service) clipIdea(ctx context.Context, a accounts.Account, models []radiance.Model, brief motion.Brief, base ideas.Brief, pictures []string) ([]provenance.PromptStep, []string, error) {
	if len(pictures) > 0 {
		brief.Seeing = true
		seen := brief.Ideas(base)
		seen.Images = pictures
		looking, cancel := context.WithTimeout(ctx, WriterWait/3)
		defer cancel()
		steps, err := s.chooseBy(looking, s.Compiler(func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			// Summing up recent work needs no eyes.
			if !slices.ContainsFunc(messages, func(m radiance.ChatMessage) bool { return len(m.Images) > 0 }) {
				return s.WriterReply(ctx, a, models, messages)
			}
			return s.Assistant.AnswerSeeing(s.Writing(ctx, a), s.Radiance, models, messages)
		}, true), seen, 1)
		if err == nil {
			return steps, pictures, nil
		}
		if asking.Declined("", err) || ctx.Err() != nil {
			return nil, nil, err
		}
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's vision writer could not come up with what the clip shows; falling back to text writer", "error", err)
		}
		brief.Seeing = false
	}
	steps, err := s.choose(ctx, a, models, brief.Ideas(base), 1)
	if err == nil && brief.Opening != nil {
		steps[0].Detail = strings.TrimPrefix(steps[0].Detail+" · "+unseen, " · ")
	}
	return steps, nil, err
}

// unseen says a clip's writer had only words for the picture it opens on.
const unseen = "Written from the picture's description, not from looking at it"

// pick makes a choice, a project's Pick for Me or a modifier, for the picture a clip opens on, with a model that sees it, else
// from what is written of it. It returns the picture for what is asked next, or none once no model could look at it,
// so a slow vision model is waited for once.
func (s *Service) pick(ctx context.Context, a accounts.Account, models []radiance.Model, choice templates.Choice, brief motion.Brief, pictures []string) (templates.Template, []string, error) {
	picked, err := choice.Make(ctx, prompts.Lines(brief.Source(), brief.Context, taste.Taste(brief.Taste)), pictures, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if len(pictures) > 0 {
			looking, cancel := context.WithTimeout(ctx, WriterWait/3)
			reply, err := s.Assistant.AnswerSeeing(s.Writing(looking, a), s.Radiance, models, messages)
			cancel()
			if err == nil || asking.Declined("", err) || ctx.Err() != nil {
				return reply, err
			}
			pictures = nil
		}
		messages = slices.Clone(messages)
		messages[1].Images = pictures
		return s.WriterReply(ctx, a, models, messages)
	})
	return picked, pictures, err
}

// framePicture is the picture a clip opens on, for a model that reads images: an image's
// thumbnail or the last frame of the clip it continues. It is "" without one.
func (s *Service) framePicture(ctx context.Context, frame *items.Media) string {
	if frame == nil || s.Media == nil {
		return ""
	}
	var (
		image string
		err   error
	)
	switch frame.Kind {
	case "image":
		image, err = s.Media.ThumbnailURL(*frame, 1<<20)
	case "video":
		image, err = s.Media.LastFrameURL(ctx, *frame, 2<<20)
	}
	if err != nil {
		slog.Warn("Dream's motion writer could not read a clip's picture; it writes from its caption", "media", frame.ID, "error", err)
		return ""
	}
	return image
}
