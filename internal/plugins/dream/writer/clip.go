package writer

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// WriteClip fixes a video card's length and replaces its prompt with a motion prompt a chat model
// writes for its model, as Chat's Animate does, or says why none was written: then any long
// rolling-window seconds override is reset to single-window default, and an H3 clip opening on a
// picture falls back to motion.Unwritten except on animate cards (which callers skip rather than
// queuing a static still-image prompt).
func (s *Service) WriteClip(ctx context.Context, a accounts.Account, c *wire.Card, cards map[string]capability.Set, seconds int, longClips string) error {
	w := c.Clip
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Params == nil {
		in.Params = map[string]any{}
	}
	canWrite := s.Assistant != nil && s.Radiance != nil && in.Model != ""
	// One of Dream's own clips is sometimes a long scene; a theme, a continuation or a closing
	// picture decides its clip's length itself. Never roll long without a writer to script its beats.
	if canWrite && w.Theme == "" && w.Closing == 0 && c.Source != "extend" {
		requests.LongClip(in.Params, cards[in.Model], longClips)
	}
	// The writer paces the clip to the length its jobs then keep.
	requests.ClipSettings(in.Params, cards[in.Model], seconds)
	c.Inputs, _ = json.Marshal(in)
	if !canWrite {
		return radiance.ErrNoModel
	}
	resetLong := func() {
		if had, ok := core.Number(in.Params["seconds"]); ok && had >= motion.LongSeconds {
			delete(in.Params, "seconds")
			requests.ClipSettings(in.Params, cards[in.Model], seconds)
			c.Inputs, _ = json.Marshal(in)
		}
	}
	sourcePrompt := c.Prompt
	brief := motion.Brief{Model: in.Model, Theme: w.Theme, Decided: w.Decided, Talk: w.Talk, Context: w.Context, Scene: c.Prompt, Taste: w.Taste, Never: w.Excluded, Avoided: w.Avoided, Explicit: a.Access.Features["uncensoredModels"]}
	if w.Modifier != "" {
		brief.Modifiers = []string{w.Modifier}
	}
	brief.Seconds, _ = core.Number(in.Params["seconds"])
	loaded := learn.Names(learn.StackOf(in.Params["loras"]))
	known, about := s.hydrateLoRAAbout(ctx, a, w.Known, append(slices.Clone(loaded), learn.Names(w.Offered)...))
	brief.LoRAs, brief.OfferedLoRAs = described(loaded, about), described(learn.Names(w.Offered), about)
	brief.Approach, brief.Strengths = w.Approach, s.strengths(ctx, a, in.Model)
	for _, name := range loaded {
		if l := known.Of(name); l.Leads() {
			brief.LeadLoRAs = append(brief.LeadLoRAs, name)
			// One made for a camera move settles the clip's.
			brief.Decided.Camera = brief.Decided.Camera || motion.Named(l.Description+". "+l.Guidance).Camera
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
	if motion.Structured(brief.Prompting) && w.Opening != 0 && c.Source != "animate" {
		c.Prompt = core.TrimPrompt(motion.Unwritten(c.Prompt))
	}
	capabilities, err := modelrecords.Capabilities(ctx, s.Store, models)
	if err != nil {
		slog.Warn("Dream's motion writer could not read the model's card; the clip keeps its prompt", "model", in.Model, "error", err)
		resetLong()
		return err
	}
	brief.Audio = capabilities[in.Model].Audio
	if brief.Guides, err = guides.Texts(ctx, s.Store, a, radiance.Kin(models, in.Model)); err != nil {
		slog.Warn("Dream's motion writer could not read the model's prompting guide", "model", in.Model, "error", err)
	}
	for id, frame := range map[int64]**items.Media{w.Opening: &brief.Opening, w.Closing: &brief.Closing} {
		if id == 0 {
			continue
		}
		item, err := s.Store.Items.Media(ctx, a.ID, id)
		if err != nil {
			slog.Warn("Dream's motion writer could not read the clip's picture; the clip keeps its prompt", "media", id, "error", err)
			resetLong()
			return err
		}
		*frame = &item
	}
	pictures := s.framePictures(ctx, brief)
	if w.Alone != "" && brief.Opening != nil && brief.Closing != nil {
		if sameShape(*brief.Opening, *brief.Closing) {
			brief.Between, pictures = s.between(ctx, a, models, brief, pictures)
		}
		if brief.Between == "" {
			brief.Closing, c.Reason, pictures = nil, w.Alone, pictures[:min(1, len(pictures))]
			in.References, in.Roles = []int64{w.Opening}, nil
		}
	}
	if brief.Opening != nil {
		from := *brief.Opening
		// What was asked between two pictures of a chat leads to the second.
		if end := brief.Closing; end != nil && end.Origin == "chat" && end.Origin == from.Origin && end.OriginRef == from.OriginRef {
			from = *end
		}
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
			seen.Seeing, seen.SeeingEnd = true, len(pictures) > 1
			looked := seen.Messages()
			looked[1].Images = pictures
			if len(messages) > 2 {
				looked = append(looked, messages[2:]...)
			}
			looking, cancel := context.WithTimeout(ctx, WriterWait/2)
			reply, err := s.seeingReply(s.Writing(looking, a), models, looked)
			cancel()
			if err == nil || radiance.Declined("", err) {
				return reply, err
			}
			if !errors.Is(err, radiance.ErrNoModel) {
				slog.Warn("Dream's vision writer failed; falling back to text writer", "error", err)
			}
			pictures = nil
		}
		return s.WriterReply(ctx, a, models, messages)
	}
	written, err := radiance.Write(radiance.WithJob(ctx, "motion"), brief.Messages(), ask, func(written *motion.Written) string {
		problem := brief.Check(written)
		if written.Usable() && c.Source == "extend" {
			const repeats = "Your prompt repeats the previous clip's prompt; continue from where it ended with a new beat and fresh camera move instead of replaying it."
			got, prev := h3.Descriptive(written.Prompt), h3.Descriptive(sourcePrompt)
			if core.Normalised(got) == core.Normalised(prev) {
				return written.Refuse(repeats)
			}
			if wording.Overlap(got, prev, "") >= 0.45 {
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
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's motion writer failed; skipping static animate fallback", "source", c.Source, "error", err)
		}
		resetLong()
		return err
	}
	c.Prompt = core.TrimPrompt(written.Prompt)
	written.Note(&in.Ideas[0])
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
	targetFamily, sourceFamily := radiance.FamilyOf(models, in.Model), radiance.FamilyOf(models, sourceModel)
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, in.Model))
	if err != nil {
		return err
	}
	if motion.Adapted(c.Prompt, prompting) && (sourceFamily == "" || targetFamily == "" || sourceFamily == targetFamily) {
		return nil
	}
	guides, err := guides.Texts(ctx, s.Store, a, radiance.Kin(models, in.Model))
	if err != nil {
		slog.Warn("Dream's remaster adapter could not read the model's prompting guide", "model", in.Model, "error", err)
	}
	capabilities, _ := modelrecords.Capabilities(ctx, s.Store, models)
	brief := motion.Brief{Model: in.Model, Prompting: prompting, Audio: capabilities[in.Model].Audio, Guides: guides, Never: never, Explicit: a.Access.Features["uncensoredModels"]}
	if len(in.References) > 0 {
		brief.Opening = &items.Media{Kind: "image"}
	}
	if slices.Contains(in.Roles, "end") {
		brief.Closing = &items.Media{Kind: "image"}
	}
	written, err := write(ctx, s, a, models, brief.Adapt(c.Prompt), brief.CheckAdapted)
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's remaster adapter failed", "model", in.Model, "error", err)
		}
		return err
	}
	c.Prompt = core.TrimPrompt(written.Prompt)
	return nil
}

// clipIdea chooses what a clip shows, with a model that reads images looking at the picture it opens on
// where there is one, and at the one it ends on, and otherwise from what is written of them. A refusal is
// final, as the motion writer's is. It returns the pictures for the motion
// writer, or "" once no model could look at it.
func (s *Service) clipIdea(ctx context.Context, a accounts.Account, models []radiance.Model, brief motion.Brief, base ideas.Brief, pictures []string) ([]provenance.PromptStep, []string, error) {
	if len(pictures) > 0 {
		brief.Seeing, brief.SeeingEnd = true, len(pictures) > 1
		seen := brief.Ideas(base)
		seen.Images = pictures
		looking, cancel := context.WithTimeout(ctx, WriterWait/3)
		defer cancel()
		steps, err := s.chooseBy(looking, s.Compiler(func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			// Summing up recent work needs no eyes.
			if !slices.ContainsFunc(messages, func(m radiance.ChatMessage) bool { return len(m.Images) > 0 }) {
				return s.WriterReply(ctx, a, models, messages)
			}
			return s.seeingReply(s.Writing(ctx, a), models, messages)
		}, true), seen, 1)
		if err == nil {
			return steps, pictures, nil
		}
		if radiance.Declined("", err) || ctx.Err() != nil {
			return nil, nil, err
		}
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's vision writer could not come up with what the clip shows; falling back to text writer", "error", err)
		}
		brief.Seeing, brief.SeeingEnd = false, false
	}
	steps, err := s.choose(ctx, a, models, brief.Ideas(base), 1)
	if err == nil && brief.Opening != nil {
		steps[0].Detail = strings.TrimPrefix(steps[0].Detail+" · Written from the picture's description, not from looking at it", " · ")
	}
	return steps, nil, err
}

// betweenPictures asks what would happen on the way from one picture to another.
const betweenPictures = `A video clip can open on one picture and end on another, in one continuous take of a few seconds. Work out what someone watching would see happen on the way from the first picture to the second.
Set "joins" to true only where the two are plainly one scene, the same people in the same place, seen from where one camera could move between them without a cut, and where getting there is an event: someone does something or something happens to them or around them, it could really be filmed, and it leaves things as the second picture has them. Set it to false where they show the same moment and nothing would happen but a small shift and back, or where a face, a body, clothing or the place would have to turn into another by itself. When in doubt, set it to false: a clip forced to end on a picture it can't reach jumps there.
In "happens", say what happens in one or two plain sentences, or leave it empty where nothing does.`

// sameShape reports whether two pictures frame alike, within the 3% a joined clip's shape may be off by
// too: a clip has one shape, so it would jump to an end picture cropped to it.
func sameShape(a, b items.Media) bool {
	shape := float64(a.Width) * float64(b.Height) / (float64(a.Height) * float64(b.Width))
	return shape > 0.97 && shape < 1.03
}

// between is what happens on the way from a clip's opening picture to its closing one, or "" where
// nothing would, or no writer could say, so the clip is better off ending as it likes. It returns the
// pictures as clipIdea does.
func (s *Service) between(ctx context.Context, a accounts.Account, models []radiance.Model, brief motion.Brief, pictures []string) (string, []string) {
	ask := func(ctx context.Context, images []string, send func(context.Context, []radiance.ChatMessage) (string, error)) (string, error) {
		attached := ""
		if len(images) > 0 {
			attached = "Both pictures are attached, the first one first: go by what you see in them over what is written of them."
		}
		answer, err := radiance.Write(radiance.WithJob(ctx, "motion"), []radiance.ChatMessage{
			{Role: "system", Content: prompts.Lines(betweenPictures, attached, prompts.Data("what is written of the pictures"), prompts.Content(brief.Explicit), prompts.JSON(`{"happens": "<what happens>", "joins": <true or false>}`))},
			{Role: "user", Content: brief.Source(), Images: images},
		}, send, func(answer *struct {
			Happens string
			Joins   bool
		}) string {
			if answer.Happens = strings.TrimSpace(answer.Happens); answer.Joins && answer.Happens == "" {
				return `You joined the pictures without saying in "happens" what happens between them.`
			}
			return ""
		})
		if err != nil || !answer.Joins {
			return "", err
		}
		return wording.Line(answer.Happens, 400), nil
	}
	if len(pictures) > 1 {
		looking, cancel := context.WithTimeout(ctx, WriterWait/6)
		happens, err := ask(looking, pictures, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			return s.seeingReply(s.Writing(ctx, a), models, messages)
		})
		cancel()
		if err == nil || radiance.Declined("", err) || ctx.Err() != nil {
			return happens, pictures
		}
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's vision writer could not compare a clip's two pictures; falling back to text writer", "error", err)
		}
		pictures = nil
	}
	happens, err := ask(ctx, nil, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.WriterReply(ctx, a, models, messages)
	})
	if err != nil {
		slog.Warn("Dream's writer could not compare a clip's two pictures; the clip opens on the first alone", "error", err)
	}
	return happens, pictures
}

// framePictures are the pictures a clip opens and ends on, for a model that reads images: none where the
// first can't be read, and it alone where there is no second.
func (s *Service) framePictures(ctx context.Context, brief motion.Brief) (out []string) {
	for _, frame := range []*items.Media{brief.Opening, brief.Closing} {
		picture := s.framePicture(ctx, frame)
		if picture == "" {
			break
		}
		out = append(out, picture)
	}
	return out
}

// framePicture is the picture a clip opens or ends on, for a model that reads images: an image's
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

// seeingReply answers messages that hold a picture with a model that reads images: the cloud vision
// model, else a resident Radiance one. It is radiance.ErrNoModel without either, or where the latter fails,
// as the text writer then takes over.
func (s *Service) seeingReply(ctx context.Context, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	if reply, ok, err := s.Assistant.AskVision(ctx, messages); err != nil || ok {
		return reply, err
	}
	model, ok := s.Assistant.LocalVision(ctx, models, false)
	if !ok {
		return "", radiance.ErrNoModel
	}
	reply, err := s.Assistant.AsPreset(ctx, model, messages, func(ctx context.Context) (string, error) {
		reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, model), model, messages, nil, nil)
		return radiance.WithoutThinking(reply.Content), err
	})
	if err != nil {
		slog.Warn("Dream's vision writer failed; falling back to text writer", "model", model, "error", err)
		return "", radiance.ErrNoModel
	}
	return reply, nil
}
