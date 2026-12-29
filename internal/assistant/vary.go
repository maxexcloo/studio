package assistant

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Seeded is a source of randomness for drawing a writer's choices.
func Seeded() *rand.Rand {
	return rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
}

// recentChanged is how many of an account's latest prompts Surprise Me's change keeps apart from.
const recentChanged = 10

// recentChanges are the prompts of the account's latest pictures, or clips, but the item being
// changed, each cut to its start.
func (s *Service) recentChanges(ctx context.Context, account int64, kind string, item int64, prompt string) (out []string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT prompt FROM media WHERE account_id=? AND kind=? AND id<>? AND prompt<>? AND deleted_at IS NULL AND trim(prompt)<>''
			ORDER BY id DESC LIMIT ?`, account, kind, item, prompt, recentChanged)
		if err != nil {
			return err
		}
		out, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var text string
			err := rows.Scan(&text)
			return radiance.Line(text, 220), err
		})
		return err
	})
	slices.Sort(out)
	return slices.Compact(out), err
}
