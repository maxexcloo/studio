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
	"github.com/maxexcloo/studio/internal/llm/choosing"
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
	clip := motion.Clip{Wait: WriterWait, Avoided: w.Avoided}
	brief := motion.Brief{Model: in.Model, Theme: w.Theme, Decided: w.Decided, Talk: w.Talk, Context: w.Context, Scene: c.Prompt, Taste: w.Taste, Never: w.Excluded, Explicit: a.Access.Features["uncensoredModels"]}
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
		clip.Notes = append(clip.Notes, "Written without the model's prompting guide, which couldn't be read")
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
	if picture := s.framePicture(ctx, brief.Opening); picture != "" {
		clip.Pictures = []string{picture}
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
	clip.Ask, clip.See = s.Ask(a, models), s.see(a, models)
	if w.Choice.Open() && brief.Opening != nil {
		theme, err := pick(ctx, w.Choice, brief, &clip)
		if err != nil {
			slog.Warn("Dream could not choose what suits the clip's picture", "error", err)
			resetLong()
			return err
		}
		brief.Theme = theme.Direction()
		brief.Settle(theme.Decides())
		clip.Notes = append(clip.Notes, "Pick for Me chose "+theme.Name)
	}
	if w.Modifiers.Open() && brief.Opening != nil {
		modifier, err := pick(ctx, w.Modifiers, brief, &clip)
		switch {
		case ctx.Err() != nil:
			resetLong()
			return ctx.Err()
		case err != nil:
			// A clip needs no modifier, so it goes on without one.
			slog.Warn("Dream could not choose a modifier for the clip", "error", err)
			clip.Notes = append(clip.Notes, "Written without a modifier, as none could be chosen")
		case modifier.Instruction == "":
			clip.Notes = append(clip.Notes, "Dream chose no modifier")
		default:
			brief.Modifiers = []string{modifier.Instruction}
			brief.Settle(modifier.Decides())
			clip.Notes = append(clip.Notes, "Dream chose the "+modifier.Name+" modifier")
		}
	}
	// A slow vision model leaves the text writer part of the wait, and once it fails the text writer
	// takes the rest of the calls, so the clip still gets its motion.
	if len(in.Ideas) == 0 {
		// A new idea's clip opens on the idea it was chosen for already.
		base, err := s.ideasBrief(ctx, a, "video", w.Excluded)
		if err == nil {
			clip.Brief = brief
			in.Ideas, err = clip.Idea(ctx, func(ask ideas.Ask) ideas.Compiler { return s.Compiler(ask, true) }, base)
		}
		if err != nil {
			slog.Warn("Dream could not come up with what the clip shows", "source", c.Source, "error", err)
			resetLong()
			return err
		}
	}
	brief.Concept, in.Guides = in.Ideas[0].Prompt, []string{guide}
	clip.Brief, clip.Given = brief, sourcePrompt+" "+w.Context
	if brief.Opening != nil {
		clip.Given += " " + brief.Opening.Caption
	}
	if c.Source == "extend" {
		clip.Before = sourcePrompt
	}
	written, err := clip.Write(ctx)
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's motion writer failed; skipping static animate fallback", "source", c.Source, "error", err)
		}
		resetLong()
		return err
	}
	c.Prompt, c.By = core.TrimPrompt(written.Prompt), written.By
	written.Note(&in.Ideas[0])
	for _, note := range clip.Notes {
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
	written, err := brief.Fit(ctx, c.Prompt, s.Ask(a, models))
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's remaster adapter failed", "model", in.Model, "error", err)
		}
		return err
	}
	c.Prompt, c.By = core.TrimPrompt(written.Prompt), written.By
	return nil
}

// see is how Dream's writing is answered for an account by a model that reads images.
func (s *Service) see(a accounts.Account, models []radiance.Model) ideas.Ask {
	return func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.Assistant.AnswerSeeing(s.Writing(ctx, a), s.Radiance, models, messages)
	}
}

// pick makes a choice, a project's Pick for Me or a modifier, for the picture a clip opens on (motion.Clip.Look).
func pick(ctx context.Context, choice templates.Choice, brief motion.Brief, clip *motion.Clip) (templates.Template, error) {
	return choice.Make(ctx, prompts.Lines(brief.Source(), brief.Context, taste.Taste(brief.Taste)), clip.Pictures, clip.Look)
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
