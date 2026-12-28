package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// guide is a model's prompting guide: its instruction for prompt writers and the negative prompt
// it adds to the model's jobs.
type guide struct{ Instruction, Negative string }

// guideFor is the prompting guide filed under the first of kin that has one (kin from
// radiance.Kin) and its name, skipping an uncensored guide the account may not use.
func guideFor(ctx context.Context, db *store.Store, a store.Account, kin []string) (guide, string, error) {
	for _, key := range kin {
		e, err := get(ctx, db, 0, "guides", key)
		if errors.Is(err, sql.ErrNoRows) || err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
			continue
		}
		if err != nil {
			return guide{}, "", err
		}
		var g guide
		if json.Unmarshal(e.Data, &g) == nil && g.Instruction != "" {
			return g, cmp.Or(e.Name, e.ID), nil
		}
	}
	return guide{}, "", nil
}

// GuideName is the name of a model's prompting guide, empty where it has none.
func GuideName(ctx context.Context, db *store.Store, a store.Account, kin []string) (string, error) {
	_, name, err := guideFor(ctx, db, a, kin)
	return name, err
}

// GuideTexts are the instructions of a model's prompting guide.
func GuideTexts(ctx context.Context, db *store.Store, a store.Account, kin []string) ([]string, error) {
	g, _, err := guideFor(ctx, db, a, kin)
	if err != nil || g.Instruction == "" {
		return nil, err
	}
	return []string{g.Instruction}, nil
}

// GuideText reads a single prompting guide by ID inside tx, skipping an uncensored guide the
// account may not use. Returns "" without a guide.
func GuideText(ctx context.Context, tx *sql.Tx, a store.Account, id string) (string, error) {
	var raw string
	var uncensored bool
	err := tx.QueryRowContext(ctx, `SELECT data,uncensored FROM library_items WHERE owner_id=0 AND kind='guides' AND id=?`, id).Scan(&raw, &uncensored)
	if errors.Is(err, sql.ErrNoRows) || err == nil && uncensored && !a.Access.Features["uncensoredModels"] {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var g guide
	if json.Unmarshal([]byte(raw), &g) != nil {
		return "", nil
	}
	return strings.TrimSpace(g.Instruction), nil
}
