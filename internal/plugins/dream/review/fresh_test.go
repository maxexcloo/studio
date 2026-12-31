package review

import (
	"context"
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// A like teaches Taste; it never has Dream make the picture or the clip again.
func TestALikeMakesNothingAgain(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"image", "video"} {
		g := dreamtest.NewShelf(t)
		s := New(&core.Service{Store: g.DB, Core: domains.New(domains.Offers{Taste: unapplied{dreamtest.Tasted(g.DB, nil).Taste()}})})
		card, made := g.Card(kind, "animate", "ready", nil), g.Clip(g.Image("a lantern", dreamtest.Star), map[string]any{"kind": kind, "hidden": 1})
		g.Exec("INSERT INTO dream_jobs(card_id,job_id) SELECT ?,job_id FROM media WHERE id=?", card, made)
		if err := g.DB.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := s.Decide(t.Context(), tx, g.A.ID, card, wire.Feedback{Named: wire.Named{ID: card}, Action: "like"})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			var cards int
			var verdict string
			err := tx.QueryRowContext(ctx, "SELECT (SELECT count(*) FROM dream_cards),(SELECT verdict FROM media WHERE id=?)", made).Scan(&cards, &verdict)
			if cards != 1 || verdict != "star" {
				t.Errorf("%s: a like left %d cards and the verdict %q", kind, cards, verdict)
			}
			return err
		})
	}
}

// unapplied is Taste turned on, but not for any area.
type unapplied struct{ domains.Taste }

func (unapplied) Applies(context.Context, *sql.Tx, int64, string) (bool, error) { return false, nil }
