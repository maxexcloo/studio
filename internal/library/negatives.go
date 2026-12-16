package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// negatives adds the negative prompts of the model's guide and of each LoRA the job names, in
// stack order, to the job's own, for a Radiance model that applies one. Each comma-separated entry is added
// once, skipping any the negative already says.
func (l library) negatives(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	if route := job.Route(); route != "image" && route != "video" {
		return nil
	}
	models, err := l.Radiance.Catalogue(ctx, l.Store, a)
	if err != nil {
		return err
	}
	capabilities, err := Capabilities(ctx, l.Store, models)
	if err != nil || !capabilities[job.Model].Negative {
		return err
	}
	g, err := guideFor(ctx, l.Store, a, radiance.Kin(models, job.Model))
	if err != nil {
		return err
	}
	added := []string{g.Negative}
	var loras []json.RawMessage
	_ = json.Unmarshal(params["loras"], &loras)
	for _, raw := range loras {
		name := loraName(raw)
		if name == "" {
			continue
		}
		e, err := get(ctx, l.Store, 0, "loras", name)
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
		added = append(added, data.Negative)
	}
	var negative string
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	said := negativeEntries(negative)
	var lead []string
	if negative = strings.TrimSpace(negative); negative != "" {
		lead = []string{negative}
	}
	for _, text := range added {
		for _, entry := range negativeEntries(text) {
			if !slices.ContainsFunc(said, func(s string) bool { return strings.EqualFold(s, entry) }) {
				said, lead = append(said, entry), append(lead, entry)
			}
		}
	}
	if merged := strings.Join(lead, ", "); merged != negative {
		params["negative_prompt"], _ = json.Marshal(merged)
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
