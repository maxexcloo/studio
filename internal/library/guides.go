package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/store"
)

// guide is a model's prompting guide: its instruction for prompt writers and the negative prompt
// it adds to the model's jobs.
type guide struct{ Instruction, Negative string }

// guideFor is the prompting guide filed under the first of kin that has one (kin from
// radiance.Kin), skipping an uncensored guide the account may not use.
func guideFor(ctx context.Context, db *store.Store, a store.Account, kin []string) (guide, error) {
	for _, key := range kin {
		e, err := get(ctx, db, 0, "guides", key)
		if errors.Is(err, sql.ErrNoRows) || err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
			continue
		}
		if err != nil {
			return guide{}, err
		}
		var g guide
		if json.Unmarshal(e.Data, &g) == nil && g.Instruction != "" {
			return g, nil
		}
	}
	return guide{}, nil
}

// GuideTexts are the instructions of a model's prompting guide. Guides serve every task, so the
// task is unused.
func GuideTexts(ctx context.Context, db *store.Store, a store.Account, kin []string, _ string) ([]string, error) {
	g, err := guideFor(ctx, db, a, kin)
	if err != nil || g.Instruction == "" {
		return nil, err
	}
	return []string{g.Instruction}, nil
}
