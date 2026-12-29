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

// Liking clip after clip of one picture grows one love pair of it, which Undo gives back.
func TestAPictureGetsOneLovePair(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	s := New(&core.Service{Store: g.DB, Core: domains.New(domains.Offers{Taste: unapplied{dreamtest.Tasted(g.DB, nil).Taste()}})})
	picture, other := g.Image("a lantern", dreamtest.Star), g.Image("a pier", dreamtest.Star)
	like := func(source string, picture int64) int64 {
		t.Helper()
		card := g.Card("video", source, "ready", nil)
		clip := g.Clip(picture, map[string]any{"hidden": 1})
		g.Exec("INSERT INTO dream_jobs(card_id,job_id) SELECT ?,job_id FROM media WHERE id=?", card, clip)
		var out Decision
		if err := g.DB.Write(t.Context(), func(tx *sql.Tx) (err error) {
			out, err = s.Decide(t.Context(), tx, g.A.ID, card, wire.Feedback{Named: wire.Named{ID: card}, Action: "like"})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return out.variation
	}
	pair := like("animate", picture)
	if pair == 0 {
		t.Fatal("a liked clip should grow a love pair")
	}
	for _, source := range []string{"love", "animate", "extend"} {
		if like(source, picture) != 0 {
			t.Errorf("a liked %s clip grew another love pair from the same picture", source)
		}
	}
	if like("animate", other) == 0 {
		t.Error("another picture's clip should grow its own love pair")
	}
	g.Exec("UPDATE dream_cards SET status='withdrawn' WHERE id=?", pair)
	if like("love", picture) != 0 {
		t.Error("a love take grew a love pair")
	}
	if like("animate", picture) == 0 {
		t.Error("with its pair withdrawn, the picture should grow one again")
	}
}

// unapplied is Taste turned on, but not for any area.
type unapplied struct{ domains.Taste }

func (unapplied) Applies(context.Context, *sql.Tx, int64, string) (bool, error) { return false, nil }
