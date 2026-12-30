package jobrequest

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// CheckWords refuses sexual work that plainly names someone under 18, reading the job's prompt, a
// long clip's prompt for each part, an audio job's instructions (a song's style or how a voice
// sounds) and what its references say, the prompt and caption of what it is made straight from, and the message that asked for it.
func (f Fitter) CheckWords(ctx context.Context, account int64, job jobs.Job, params map[string]json.RawMessage) error {
	var prompt, instructions string
	_ = json.Unmarshal(params["prompt"], &prompt)
	_ = json.Unmarshal(params["instructions"], &instructions)
	asked, _ := ctx.Value(askedKey{}).([]string)
	texts := append([]string{prompt, instructions}, asked...)
	for _, spoken := range provenance.SpokenOf(params) {
		texts = append(texts, spoken.Text)
	}
	for _, part := range ClipParts(params) {
		texts = append(texts, part.Prompt)
	}
	var sources []int64
	// A picture made again or varied from its words alone isn't made from its parent.
	if job.ParentID != nil && (job.Kind == "upscale" || job.Action == "animate" || job.Action == "edit" || job.Action == "extend") {
		sources = append(sources, *job.ParentID)
	}
	for _, ref := range job.References {
		sources = append(sources, ref.ID)
	}
	items, err := f.db.Items.MediaByID(ctx, account, sources)
	if err != nil {
		return err
	}
	for _, item := range items {
		texts = append(texts, item.Prompt, item.Caption)
	}
	if safety.Refused(texts...) {
		return failures.FieldError{Field: "request.prompt", Err: safety.ErrRefused}
	}
	return nil
}
