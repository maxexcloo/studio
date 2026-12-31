package generate

import (
	"context"
	"database/sql"
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Ideas start from the likes that look least like what Dream just made, and those chosen together are unlike one
// another; a like without a vector waits until the rest have had their turn.
func TestIdeasStartFromTheLeastFollowedLikes(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	picture := func(name, origin string, angle float64) taste.Liked {
		id := g.Image(name, map[string]any{"origin": origin, "verdict": "star"})
		if angle >= 0 {
			g.Exec("INSERT INTO media_vectors(media_id,account_id,model,vector) VALUES (?,?,'e',?)", id, g.A.ID, items.EncodeVector(dreamtest.Angled(angle)))
		}
		return taste.Liked{ID: id, Prompt: name}
	}
	picture("made", "dream", 0)
	liked := []taste.Liked{picture("same again", "chat", .1), picture("no vector", "chat", -1), picture("far", "chat", 1.5), picture("nearly as far", "chat", 1.4), picture("between", "chat", .7)}
	first := func(n int) (names []string) {
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			got, err := builder{tx: tx, ctx: ctx, account: g.A, rng: dreamtest.Seeded()}.leastFollowed(liked, n)
			for _, l := range got {
				names = append(names, l.Prompt)
			}
			return err
		})
		return names
	}
	if got := fmt.Sprint(first(2)); got != "[far between]" {
		t.Errorf("the least followed: %s", got)
	}
	if got := first(9); len(got) != 5 || got[0] != "far" || got[4] != "no vector" {
		t.Errorf("all of them: %v", got)
	}
	// Once Dream has gone that way, the next idea goes another.
	picture("made since", "dream", 1.5)
	if got := first(1); got[0] != "between" {
		t.Errorf("after following it: %v", got)
	}
}
