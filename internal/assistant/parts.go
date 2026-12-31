package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// prepare settles a job's enhancement, and says whether a text model can write a long clip's parts.
func (s *Service) prepare(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	if job.Kind == "video" && a.Access.Features["promptAssistant"] {
		_, err := s.Texts().TextModel(ctx, a, "")
		job.InParts = err == nil
	}
	return s.PrepareEnhance(ctx, a, job, params)
}

// expand enhances a job's prompt, then writes the prompts of a long clip's parts from it. A part
// left unwritten fails the job, as its clip would play the same events again.
func (s *Service) expand(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	if err := s.unsectioned(ctx, a, job, params); err != nil {
		return err
	}
	adapted, err := s.Enhance(ctx, a, job, params)
	if err != nil {
		return err
	}
	if err := s.adaptMotion(ctx, a, job, params, adapted); err != nil {
		return err
	}
	parts := jobrequest.ClipParts(params)
	if len(parts) == 0 || parts[0].Prompt != "" {
		return nil
	}
	ctx, writers := asking.WithWriters(guides.Following(ctx, job.FollowsGuides()))
	if err := s.writeParts(ctx, a, *job, params, parts); err != nil {
		if ctx.Err() != nil {
			return err
		}
		slog.Warn("write a long clip's parts", "job", job.ID, "error", err)
		return nil
	}
	jobrequest.SetClipParts(params, parts)
	prompthistory.Note(job, params, provenance.StepParts, writers.Last(), "")
	return nil
}

// unsectioned gives a picture or a voice made from a clip's prompt what the clip shows, without its
// sections, whose labels would be drawn or read aloud.
func (s *Service) unsectioned(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	var prompt string
	if job.Kind != "image" && job.Kind != "audio" || json.Unmarshal(params["prompt"], &prompt) != nil || !sectioned(prompt) {
		return nil
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(s.known(ctx, a), job.Model))
	if err != nil || motion.Structured(prompting) {
		return err
	}
	plain := h3.Still(prompt)
	if job.Kind == "audio" {
		plain = cmp.Or(h3.Shown(prompt), prompt)
	}
	params["prompt"], _ = json.Marshal(plain)
	prompthistory.Note(job, params, provenance.StepAdapted, "", "")
	return nil
}

// sectioned reports whether a prompt is written in sections, which only some video models read.
func sectioned(prompt string) bool { return !motion.Adapted(prompt, models.Prompting{}) }

// adaptMotion writes a clip's motion prompt again for its model: one in sections for a model that takes
// prose, however it came there, and one a retry or fallback moved to another family than it was written
// for, unless Enhance has just adapted it. The job keeps the prompt it was written with, so a later move
// adapts that one. A failed rewrite sends the prompt without its sections' labels.
func (s *Service) adaptMotion(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage, adapted bool) error {
	var prompt string
	if job.Kind != "video" || json.Unmarshal(params["prompt"], &prompt) != nil || strings.TrimSpace(prompt) == "" {
		return nil
	}
	moved := !adapted && job.Fallback != "" && (job.Action == "animate" || job.Action == "extend" || job.Origin == "dream")
	if !moved && !sectioned(prompt) {
		return nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil && (moved || ctx.Err() != nil) {
		return err
	}
	// A cloud model's family is in its name, but only Radiance's list says how one of its own takes a prompt,
	// and most clips in sections are for one that reads them.
	if job.Provider != provenance.ProviderCloud && !slices.ContainsFunc(models, func(m radiance.Model) bool { return m.ID == job.Model }) {
		slog.Warn("a clip's model isn't listed, so its prompt runs as written", "job", job.ID, "model", job.Model, "error", err)
		prompthistory.Skip(job, params, "Not adapted to the model, as Radiance doesn't list it")
		return nil
	}
	family := func(id string) string { return radiance.Kin(models, id)[0] }
	target := family(job.Model)
	from := []string{movedFrom(models, *job)}
	if job.RetryOf != 0 {
		if first, err := s.Store.Jobs.Job(ctx, a.ID, job.RetryOf); err == nil {
			from = append(from, family(first.Model))
		}
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, job.Model))
	if err != nil {
		return err
	}
	if motion.Adapted(prompt, prompting) && (!moved || !slices.ContainsFunc(from, func(f string) bool { return f != target })) {
		return nil
	}
	send := func(text, model string) {
		params["prompt"], _ = json.Marshal(text)
		prompthistory.Note(job, params, provenance.StepAdapted, model, "")
	}
	written, err := s.adapted(guides.Following(ctx, job.FollowsGuides()), a, models, *job, prompting, params, prompt)
	switch {
	case err == nil:
		send(written.prompt, written.model)
	case ctx.Err() != nil:
		return err
	default:
		slog.Warn("write a clip's prompt for its model", "job", job.ID, "model", job.Model, "error", err)
		why := notAdapted
		if !motion.Structured(prompting) && !motion.Adapted(prompt, prompting) {
			with := func(role string) bool {
				return slices.ContainsFunc(job.References, func(ref provenance.Reference) bool { return ref.Role == role })
			}
			// The writer's first-frame line says its numbers start from the opening picture; else references come first.
			opens := with("start") && (strings.Contains(prompt, h3.FirstFrame) || !with("reference"))
			params["prompt"], _ = json.Marshal(motion.Plain(prompt, opens, with("end")))
			why += "; only its sections' labels were taken out"
		}
		prompthistory.Skip(job, params, why)
	}
	return nil
}

// movedFrom is the family of the model a job last switched from, and its own where a default changed.
func movedFrom(models []radiance.Model, job jobs.Job) string {
	for _, step := range slices.Backward(job.History) {
		if step.Step == provenance.StepSwitched {
			return radiance.Kin(models, cmp.Or(step.From, job.Model))[0]
		}
	}
	return radiance.Kin(models, job.Model)[0]
}

// adapted is a clip's prompt written again for its model, once for the clips of a run that share all it is
// written to.
func (s *Service) adapted(ctx context.Context, a accounts.Account, models []radiance.Model, job jobs.Job, prompting models.Prompting, params map[string]json.RawMessage, prompt string) (enhancement, error) {
	writer, err := s.Texts().TextModel(ctx, a, "")
	if err != nil {
		return enhancement{}, err
	}
	video, err := s.Generation(ctx, models, job.Model)
	if err != nil {
		return enhancement{}, err
	}
	b := motion.Brief{Model: job.Model, Prompting: prompting, Audio: video.Audio, Explicit: a.Access.Features["uncensoredModels"]}
	var seconds json.Number
	if json.Unmarshal(params["seconds"], &seconds) == nil {
		b.Seconds, _ = seconds.Float64()
	}
	if b.Guides, err = s.Guides(ctx, a, models, job.Model); err != nil {
		return enhancement{}, err
	}
	if b.Never, err = s.neverBut(ctx, a.ID, prompt); err != nil {
		return enhancement{}, err
	}
	if b.Opening, b.Closing, err = s.partFrames(ctx, a.ID, job); err != nil {
		return enhancement{}, err
	}
	key := enhanceKey{account: a.ID, run: job.RewriteRun(), model: strings.Join(b.Guides, "\x00"), prompt: prompt,
		clip: clipKey{prompting, b.Audio, b.Seconds, mediaID(b.Opening), mediaID(b.Closing)}}
	return s.enhanced.once(ctx, key, func() (enhancement, error) {
		ctx, writers := asking.WithWriters(asking.WithUncensored(asking.WithJob(ctx, "motion"), a.Access.Features["uncensoredModels"]))
		written, err := choosing.WriteAs(ctx, s.Texts(), a, writer, b.Adapt(prompt), b.CheckAdapted)
		return enhancement{prompt: written.Prompt, model: writers.Last()}, err
	})
}

func mediaID(item *items.Media) int64 {
	if item == nil {
		return 0
	}
	return item.ID
}

// writeParts shares a long clip's prompt out between its parts, in turn, so each carries on from
// what the one before showed.
func (s *Service) writeParts(ctx context.Context, a accounts.Account, job jobs.Job, params map[string]json.RawMessage, parts []jobrequest.ClipPart) error {
	var whole string
	if err := json.Unmarshal(params["prompt"], &whole); err != nil {
		return err
	}
	writer, err := s.Texts().TextModel(ctx, a, "")
	if err != nil {
		return err
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	video, err := s.Generation(ctx, models, job.Model)
	if err != nil {
		return err
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, job.Model))
	if err != nil {
		return err
	}
	brief := motion.Brief{Model: job.Model, Prompting: prompting, Audio: video.Audio, Explicit: a.Access.Features["uncensoredModels"]}
	if brief.Guides, err = s.Guides(ctx, a, models, job.Model); err != nil {
		return err
	}
	if brief.Never, err = s.neverBut(ctx, a.ID, whole); err != nil {
		return err
	}
	opening, closing, err := s.partFrames(ctx, a.ID, job)
	if err != nil {
		return err
	}
	ctx = asking.WithUncensored(asking.WithJob(ctx, "motion"), a.Access.Features["uncensoredModels"])
	for i := range parts {
		b := brief
		b.Seconds, b.Opening, b.Scene = parts[i].Seconds, opening, whole
		if i > 0 {
			b.Opening = &items.Media{Kind: "video", Prompt: parts[i-1].Prompt}
		}
		if i == len(parts)-1 {
			b.Closing = closing
		}
		b.Theme = partTheme(whole, i, len(parts))
		written, err := choosing.WriteAs(ctx, s.Texts(), a, writer, b.Messages(), func(w *motion.Written) string {
			if problem := b.Check(w); problem != "" {
				return problem
			}
			if i > 0 && wording.Overlap(h3.Descriptive(w.Prompt), h3.Descriptive(parts[i-1].Prompt), "") >= wording.Same {
				return "Your prompt repeats the part before; carry on from its last frame into what happens next."
			}
			return ""
		})
		if err != nil {
			return err
		}
		parts[i].Prompt = written.Prompt
	}
	return nil
}

func partTheme(whole string, i, n int) string {
	share := "Leave everything later for the parts after it, and end mid-action rather than on a finish."
	if i == n-1 {
		share = "Everything before it has already happened in the earlier parts: bring the clip to its end."
	} else if i > 0 {
		share = "Everything before it has already happened in the earlier parts. " + share
	}
	return fmt.Sprintf("This is part %d of %d of one longer clip, made in order and joined without a gap. Share the whole clip below out evenly between the parts, in order, and write only this part's share. %s Keep the people, outfits, voices, place, light, style and way of filming the whole clip has, naming them again in the same words.\nThe whole clip: %s", i+1, n, share, whole)
}

// partFrames are what a long clip opens and ends on: the clip it extends or its start picture, and
// its end picture. One with reference pictures opens on its words, as its prompt numbers those.
func (s *Service) partFrames(ctx context.Context, account int64, job jobs.Job) (opening, closing *items.Media, err error) {
	numbered := false
	for _, ref := range job.References {
		id, frame := ref.ID, &opening
		switch ref.Role {
		case "start":
			if job.Action == "extend" && job.ParentID != nil {
				id = *job.ParentID
			}
		case "end":
			frame = &closing
		default:
			numbered = true
			continue
		}
		item, err := s.Store.Items.Media(ctx, account, id)
		if err != nil {
			return nil, nil, err
		}
		*frame = &item
	}
	if numbered {
		opening = nil
	}
	return opening, closing, nil
}
