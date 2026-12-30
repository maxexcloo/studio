package review

import (
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
)

func TestNotMyTasteTeachesAndUndoTakesItBack(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Context: ctx, Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	var last int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 8 {
			last = dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0), dreamtest.Angled(1)})
			if _, err := tx.Exec(`UPDATE media SET tags='["clown"]' WHERE job_id IN (SELECT job_id FROM dream_jobs WHERE card_id=?)`, last); err != nil {
				return err
			}
			reason := "taste"
			// A glitch says nothing of taste.
			if i < 2 {
				reason = "glitch"
			}
			if _, err := s.Decide(ctx, tx, a.ID, last, wire.Feedback{Action: "neither", Reason: reason}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	suggested := func() (out []string) {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			asks, err := preferences.Asks(ctx, tx, a.ID)
			for _, ask := range asks {
				if ask.Suggested {
					out = append(out, ask.Phrase)
				}
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := suggested(); !slices.Equal(got, []string{"clown"}) {
		t.Fatalf("six Not My Taste passes should suggest their shared tag: %q", got)
	}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	r.SetPathValue("id", fmt.Sprint(last))
	w := httptest.NewRecorder()
	plugin.Handle(s.Undo).Serve(w, r, a)
	if got := suggested(); w.Code != 204 || len(got) != 0 {
		t.Errorf("undo (%d) kept what the pass taught: %q", w.Code, got)
	}
}

// Undoing a card takes back the verdicts it gave, never one the person gave the result since.
func TestUndoKeepsALaterVerdict(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Context: ctx, Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	var card int64
	var ids []int64
	if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		card = dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0), dreamtest.Angled(1)})
		if ids, err = resultIDs(ctx, tx, card, a.ID); err != nil {
			return err
		}
		_, err = s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "members", Members: map[int64]string{ids[0]: "like", ids[1]: "like"}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.Items.Rate(ctx, a.ID, ids[0], new("hide")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Undo(ctx, a, wire.Named{ID: card}); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"hide", "neutral"} {
		if item, err := db.Items.Media(ctx, a.ID, ids[i]); err != nil || item.Verdict != want {
			t.Errorf("result %d is %q after undo, want %q: %v", i, item.Verdict, want, err)
		}
	}
}

func TestComparisonSideNotMyTasteTeachesAndLocalTasteLikeStarsMedia(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Context: ctx, Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for range 6 {
			card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0), dreamtest.Angled(1)})
			ids, err := resultIDs(ctx, tx, card, a.ID)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(`UPDATE media SET tags='["clown"]' WHERE id=?`, ids[1]); err != nil {
				return err
			}
			if _, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{
				Action:  "members",
				Members: map[int64]string{ids[0]: "keep", ids[1]: "dislike"},
				Reasons: map[int64]string{ids[1]: "taste"},
			}); err != nil {
				return err
			}
		}
		var project int64
		if err := tx.QueryRow(`INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled,local_taste) VALUES (?,'Local','','','',1,1) RETURNING id`, a.ID).Scan(&project); err != nil {
			return err
		}
		card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0)})
		if _, err := tx.Exec(`UPDATE dream_cards SET project_id=? WHERE id=?`, project, card); err != nil {
			return err
		}
		ids, err := resultIDs(ctx, tx, card, a.ID)
		if err != nil {
			return err
		}
		if _, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "like"}); err != nil {
			return err
		}
		var verdict string
		var teaches bool
		if err := tx.QueryRow(`SELECT verdict FROM media WHERE id=?`, ids[0]).Scan(&verdict); err != nil {
			return err
		}
		if err := tx.QueryRow(`SELECT teaches FROM media_verdicts WHERE media_id=? ORDER BY id DESC LIMIT 1`, ids[0]).Scan(&teaches); err != nil {
			return err
		}
		if verdict != "star" || teaches {
			t.Fatalf("like in a local-taste project should star without teaching, got verdict=%q teaches=%v", verdict, teaches)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var suggested []string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		asks, err := preferences.Asks(ctx, tx, a.ID)
		for _, ask := range asks {
			if ask.Suggested {
				suggested = append(suggested, ask.Phrase)
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(suggested, []string{"clown"}) {
		t.Fatalf("Not My Taste on comparison sides should teach Taste: %q", suggested)
	}
}
