// Package guides is Library's prompting guides: what an administrator has written on how a model, or its
// family, is best prompted. A prompt's writer is given its model's guide unchanged.
package guides

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Guide is a model's prompting guide: its instruction for prompt writers and the negative prompt
// it adds to the model's jobs.
type Guide struct{ Instruction, Negative string }

// For is the prompting guide filed under the first of kin that has one (kin from
// radiance.Kin) and its name and version, skipping an uncensored guide the account may not use.
func For(ctx context.Context, db *store.Store, a accounts.Account, kin []string) (Guide, string, error) {
	for _, key := range kin {
		e, err := records.Get(ctx, db, 0, "guides", key)
		if errors.Is(err, sql.ErrNoRows) || err == nil && e.Uncensored && !a.Access.Features["uncensoredModels"] {
			continue
		}
		if err != nil {
			return Guide{}, "", err
		}
		var g Guide
		if json.Unmarshal(e.Data, &g) == nil && g.Instruction != "" {
			return g, fmt.Sprintf("%s (version %d)", cmp.Or(e.Name, e.ID), e.Version), nil
		}
	}
	return Guide{}, "", nil
}

type followingKey struct{}

// Following says whether what is written with ctx follows prompting guides, as it does unless told
// otherwise: with Follow Guides off, Texts and Name find none, whichever writer asks.
func Following(ctx context.Context, follow bool) context.Context {
	return context.WithValue(ctx, followingKey{}, follow)
}

// Followed reports whether what is written with ctx follows prompting guides.
func Followed(ctx context.Context) bool {
	follow, said := ctx.Value(followingKey{}).(bool)
	return follow || !said
}

// Name is the name and version of a model's prompting guide, which Prompt History keeps, empty
// where it has none or ctx doesn't follow it.
func Name(ctx context.Context, db *store.Store, a accounts.Account, kin []string) (string, error) {
	if !Followed(ctx) {
		return "", nil
	}
	_, name, err := For(ctx, db, a, kin)
	return name, err
}

// Texts are the instructions of a model's prompting guide, none where ctx doesn't follow it.
func Texts(ctx context.Context, db *store.Store, a accounts.Account, kin []string) ([]string, error) {
	if !Followed(ctx) {
		return nil, nil
	}
	g, _, err := For(ctx, db, a, kin)
	if err != nil || g.Instruction == "" {
		return nil, err
	}
	return []string{g.Instruction}, nil
}

// Text reads a single prompting guide by ID inside tx, skipping an uncensored guide the
// account may not use. Returns "" without a guide.
func Text(ctx context.Context, tx *sql.Tx, a accounts.Account, id string) (string, error) {
	var raw string
	var uncensored bool
	err := tx.QueryRowContext(ctx, `SELECT data,uncensored FROM library_items WHERE owner_id=0 AND kind='guides' AND id=?`, id).Scan(&raw, &uncensored)
	if errors.Is(err, sql.ErrNoRows) || err == nil && uncensored && !a.Access.Features["uncensoredModels"] {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var g Guide
	if json.Unmarshal([]byte(raw), &g) != nil {
		return "", nil
	}
	return strings.TrimSpace(g.Instruction), nil
}

// Valid checks what a guide's record says, for one about to be saved.
func Valid(e *records.Entry) error {
	var says models.GuidePrompting
	if json.Unmarshal(e.Data, &says) != nil {
		return records.ErrInvalid
	}
	if !says.Format.Known() {
		return plugin.InputError("A guide's prompt format is prose or sections")
	}
	return nil
}
