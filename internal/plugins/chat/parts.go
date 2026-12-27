package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// prepare settles a job's enhancement, and says whether Chat can write a long clip's parts.
func (s *service) prepare(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	if job.Kind == "video" && a.Access.Features["promptAssistant"] {
		_, err := s.writer(ctx, a, "")
		job.InParts = err == nil
	}
	return s.prepareEnhance(ctx, a, job, params)
}

// expand enhances a job's prompt, then writes the prompts of a long clip's parts from it. A part
// left unwritten fails the job, as its clip would play the same events again.
func (s *service) expand(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	if err := s.enhance(ctx, a, job, params); err != nil {
		return err
	}
	parts := queue.ClipParts(params)
	if len(parts) == 0 || parts[0].Prompt != "" {
		return nil
	}
	if err := s.writeParts(ctx, a, *job, params, parts); err != nil {
		if ctx.Err() != nil {
			return err
		}
		slog.Warn("write a long clip's parts", "job", job.ID, "error", err)
		return nil
	}
	queue.SetClipParts(params, parts)
	return nil
}

// writeParts shares a long clip's prompt out between its parts, in turn, so each carries on from
// what the one before showed.
func (s *service) writeParts(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage, parts []queue.ClipPart) error {
	var whole string
	if err := json.Unmarshal(params["prompt"], &whole); err != nil {
		return err
	}
	writer, err := s.writer(ctx, a, "")
	if err != nil {
		return err
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return err
	}
	video, err := s.generation(ctx, models, job.Model)
	if err != nil {
		return err
	}
	brief := motion.Brief{Model: job.Model, Audio: video.Audio, Explicit: a.Access.Features["uncensoredModels"]}
	for _, m := range models {
		if m.ID == job.Model {
			brief.Family = m.Metadata.FamilyName
		}
	}
	if brief.Guides, err = s.guides(ctx, a, models, job.Model); err != nil {
		return err
	}
	opening, closing, err := s.partFrames(ctx, a.ID, job)
	if err != nil {
		return err
	}
	ctx = radiance.WithUncensored(radiance.WithJob(ctx, "motion"), a.Access.Features["uncensoredModels"])
	for i := range parts {
		b := brief
		b.Seconds, b.Opening, b.Scene = parts[i].Seconds, opening, whole
		if i > 0 {
			b.Opening = &store.Media{Kind: "video", Prompt: parts[i-1].Prompt}
		}
		if i == len(parts)-1 {
			b.Closing = closing
		}
		b.Theme = partTheme(whole, i, len(parts))
		written, err := writeAs(radiance.WithTemperature(ctx, 0.7), s, a, writer, b.Messages(), func(w *motion.Written) string {
			if problem := b.Check(w); problem != "" {
				return problem
			}
			if i > 0 && prompts.Overlap(h3.Descriptive(w.Prompt), h3.Descriptive(parts[i-1].Prompt), "") >= 0.6 {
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
func (s *service) partFrames(ctx context.Context, account int64, job store.Job) (opening, closing *store.Media, err error) {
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
		item, err := s.Store.Media(ctx, account, id)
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
