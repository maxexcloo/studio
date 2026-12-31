package worker

import (
	"context"
	"database/sql"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

// A dislike drops the waiting picks it touches: one from the same like or source, or with a LoRA the disliked
// result loaded. One judged before the pick, a Glitch, a like, a lost comparison and Dream's own discards drop
// none, nor does anything drop what the person asked for.
func TestADislikeDropsTheWaitingPicksItTouches(t *testing.T) {
	t.Parallel()
	const written = 1000
	for name, c := range map[string]struct {
		choice, verdict, reason, by string
		at                          int64
		touched                     bool
	}{
		"disliked since":         {"pass", "dislike", "taste", "you", written + 1, true},
		"too similar since":      {"pass", "dislike", "similar", "you", written + 1, true},
		"disliked before":        {"pass", "dislike", "taste", "you", written - 1, false},
		"a glitch":               {"pass", "dislike", "glitch", "you", written + 1, false},
		"liked":                  {"like", "like", "", "you", written + 1, false},
		"beaten in a comparison": {"pass", "winner", "", "you", written + 1, false},
		"set aside by Dream":     {"pass", "dislike", "similar", "dream", written + 1, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := dreamtest.NewShelf(t)
			source, other := g.Image("a pier", dreamtest.Star), g.Image("a reef", dreamtest.Star)
			judged := g.Image("a lantern", nil)
			g.Exec("INSERT INTO media_loras(media_id,account_id,name) VALUES (?,?,'ink')", judged, g.A.ID)
			g.Choose(g.Card("image", "taste", "decided", map[string]any{"decided_by": c.by, "decided_at": c.at, "verdict": c.verdict, "pass_reason": c.reason, "source_id": source, "inputs": `{"likes":["a harbour"]}`}), judged, c.choice)
			wait := func(source, inputs string, media any) int64 {
				return g.Card("image", source, "pending", map[string]any{"created_at": written, "inputs": inputs, "source_id": media})
			}
			touched := []int64{wait("taste", `{"likes":["a harbour"]}`, nil), wait("animate", `{}`, source), wait("explore", `{"params":{"loras":[{"name":"ink","weight":1}]}}`, nil)}
			wait("taste", `{"likes":["a quay"]}`, nil)
			wait("animate", `{}`, other)
			wait("explore", `{"params":{"loras":[{"name":"grain","weight":1}]}}`, nil)
			wait("steer", `{"likes":["a harbour"]}`, source)
			if !c.touched {
				touched = nil
			}
			g.Read(func(ctx context.Context, tx *sql.Tx) error {
				got, err := outdatedPicks(ctx, tx, g.A.ID)
				if slices.Sort(got); !slices.Equal(got, touched) {
					t.Errorf("dropped %v, want %v", got, touched)
				}
				return err
			})
		})
	}
}

// A pick whose picture was deleted or disliked since is dropped, and a change in Taste drops all of Dream's own
// picks, but never what the person asked for.
func TestPicksGoWithTheirSourceAndWithTaste(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	gone, stays := g.Image("a pier", map[string]any{"deleted_at": 1}), g.Image("a reef", dreamtest.Star)
	lost := g.Card("video", "animate", "pending", map[string]any{"source_id": gone})
	own := []int64{lost, g.Card("video", "animate", "pending", map[string]any{"source_id": stays}), g.Card("image", "explore", "pending", nil)}
	g.Card("image", "steer", "pending", map[string]any{"source_id": stays})
	g.Card("image", "saved", "pending", nil)
	g.Card("image", "revisit", "pending", map[string]any{"reason": "Trying what was added to the project"})
	g.Card("image", "comparison", "pending", map[string]any{"reason": "Trying a LoRA added to the project"})
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		got, err := outdatedPicks(ctx, tx, g.A.ID)
		if !slices.Equal(got, []int64{lost}) {
			t.Errorf("dropped %v, want the one whose picture is gone, %d", got, lost)
		}
		return err
	})
	s := New(&core.Service{Store: g.DB, Context: t.Context(), Core: dreamtest.Tasted(g.DB, nil), Publish: func(int64, string, any) error { return nil }, Scheduler: core.NewScheduler()})
	withdrawn := func() (ids []int64) {
		g.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
			ids, err = cardIDs(tx.QueryContext(ctx, "SELECT id FROM dream_cards WHERE status='withdrawn' ORDER BY id"))
			return err
		})
		return ids
	}
	s.TasteChanged(g.A.ID, plugin.TasteChange{Action: "asks"})
	s.TasteChanged(g.A.ID, plugin.TasteChange{Action: "suggestions"})
	if got := withdrawn(); len(got) != 0 {
		t.Errorf("what Studio learnt by itself dropped %v", got)
	}
	s.TasteChanged(g.A.ID, plugin.TasteChange{Action: "preferences"})
	if got := withdrawn(); !slices.Equal(got, own) {
		t.Errorf("a change in Taste dropped %v, want %v", got, own)
	}
}
