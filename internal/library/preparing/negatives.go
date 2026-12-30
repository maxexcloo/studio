package preparing

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// negatives adds the negative prompts of the model's guide, unless the job doesn't follow guides,
// and of each LoRA the job names, in stack order, to the job's own, for a Radiance model that
// applies one. Each comma-separated entry is added once, skipping any the negative already says.
func (s *Service) negatives(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	if route := job.Route(); route != "image" && route != "video" {
		return nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	capabilities, err := modelrecords.Capabilities(ctx, s.Store, models)
	if err != nil || !capabilities[job.Model].Negative {
		return err
	}
	var guided string
	var added []string
	if job.FollowsGuides() {
		g, name, err := guides.For(ctx, s.Store, a, radiance.Kin(models, job.Model))
		if err != nil {
			return err
		}
		added, guided = append(added, g.Negative), name
	}
	guides := len(added)
	var names []string
	for _, lora := range provenance.LoRAsOf(params) {
		e, err := records.Get(ctx, s.Store, 0, "loras", lora.Name)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		var data struct{ Negative string }
		if err := json.Unmarshal(e.Data, &data); err != nil {
			return err
		}
		added, names = append(added, data.Negative), append(names, cmp.Or(e.Name, lora.Name))
	}
	var negative string
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	said := negativeEntries(negative)
	var lead []string
	if negative = strings.TrimSpace(negative); negative != "" {
		lead = []string{negative}
	}
	add := func(texts []string) (from []int) {
		for i, text := range texts {
			before := len(lead)
			for _, entry := range negativeEntries(text) {
				if !slices.ContainsFunc(said, func(s string) bool { return strings.EqualFold(s, entry) }) {
					said, lead = append(said, entry), append(lead, entry)
				}
			}
			if len(lead) > before {
				from = append(from, i)
			}
		}
		if len(from) > 0 {
			params["negative_prompt"], _ = json.Marshal(strings.Join(lead, ", "))
		}
		return from
	}
	if len(add(added[:guides])) > 0 {
		prompthistory.Note(job, params, provenance.StepGuide, "", guided)
	}
	if from := add(added[guides:]); len(from) > 0 {
		used := make([]string, len(from))
		for i, at := range from {
			used[i] = names[at]
		}
		prompthistory.Note(job, params, provenance.StepLoRAs, "", strings.Join(used, ", "))
	}
	return nil
}

// negativeEntries are a negative prompt's comma-separated entries.
func negativeEntries(negative string) []string {
	var out []string
	for entry := range strings.SplitSeq(negative, ",") {
		if entry = strings.TrimSpace(entry); entry != "" {
			out = append(out, entry)
		}
	}
	return out
}
