package review

import (
	"database/sql"
	"errors"
	"io/fs"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestDeleteDiscardsKeepsWhatThePassTaught(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	root := t.TempDir()
	files, err := media.New(root, db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "x"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Media: files, Publish: func(int64, string, any) error { return nil }})
	var card int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		card = dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
		if _, err := tx.Exec("UPDATE dream_cards SET format='single',members=1,source='explore' WHERE id=?", card); err != nil {
			return err
		}
		_, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "dislike", Reason: "taste"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	plugin.Handle(s.DeleteDiscards).Serve(w, httptest.NewRequestWithContext(ctx, "POST", "/discards/delete", nil), a)
	if w.Code != 200 || w.Body.String() != "{\"deleted\":1}\n" {
		t.Fatalf("Delete Discards: %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "x")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the discard's file should be gone: %v", err)
	}
	var judged learn.Tally
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		m, err := learn.ReadMix(ctx, tx, a.ID, "image")
		judged = m.Judged["model:a"]
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if judged != (learn.Tally{Liked: 0, Total: 1}) {
		t.Errorf("Dream should still count the pass: %+v", judged)
	}
	undoW := httptest.NewRecorder()
	undoR := httptest.NewRequestWithContext(ctx, "POST", "/cards/"+strconv.FormatInt(card, 10)+"/undo", nil)
	undoR.SetPathValue("id", strconv.FormatInt(card, 10))
	plugin.Handle(s.Undo).Serve(undoW, undoR, a)
	if undoW.Code != 409 {
		t.Errorf("undoing a card whose discards were deleted should conflict, got %d: %s", undoW.Code, undoW.Body.String())
	}
}

func TestDeleteDiscardsKeepsUnreviewedAutoDiscardsUnlessAsked(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	root := t.TempDir()
	files, err := media.New(root, db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Media: files, Publish: func(int64, string, any) error { return nil }})
	var unreviewedMedia, reviewedMedia int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		makeAuto := func(path string, viewed bool) int64 {
			if err := os.WriteFile(filepath.Join(root, path), []byte("x"), 0o600); err != nil {
				t.Fatal(err)
			}
			card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
			if _, err := tx.Exec("UPDATE dream_cards SET format='single',members=1,source='explore' WHERE id=?", card); err != nil {
				t.Fatal(err)
			}
			var m int64
			if err := tx.QueryRow("SELECT m.id FROM media m JOIN dream_jobs d ON d.job_id=m.job_id WHERE d.card_id=?", card).Scan(&m); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.Exec("UPDATE media SET path=? WHERE id=?", path, m); err != nil {
				t.Fatal(err)
			}
			if _, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "dislike", Reason: "glitch"}); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.Exec("UPDATE dream_cards SET decided_by='dream' WHERE id=?", card); err != nil {
				t.Fatal(err)
			}
			if viewed {
				if _, err := tx.Exec("UPDATE media SET viewed_at=1000 WHERE id=?", m); err != nil {
					t.Fatal(err)
				}
			}
			return m
		}
		unreviewedMedia = makeAuto("unreviewed", false)
		reviewedMedia = makeAuto("reviewed", true)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// Default delete removes only the reviewed discard and preserves the unreviewed Dream-set-aside one.
	w := httptest.NewRecorder()
	plugin.Handle(s.DeleteDiscards).Serve(w, httptest.NewRequestWithContext(ctx, "DELETE", "/discarded", nil), a)
	if w.Code != 200 || w.Body.String() != "{\"deleted\":1}\n" {
		t.Fatalf("default Delete Discards: %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "reviewed")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("reviewed discard file should be gone: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "unreviewed")); err != nil {
		t.Errorf("unreviewed Dream discard file should stay: %v", err)
	}
	// Asking explicitly with all=true removes the unreviewed discard too.
	w = httptest.NewRecorder()
	plugin.Handle(s.DeleteDiscards).Serve(w, httptest.NewRequestWithContext(ctx, "DELETE", "/discarded?all=true", nil), a)
	if w.Code != 200 || w.Body.String() != "{\"deleted\":1}\n" {
		t.Fatalf("all=true Delete Discards: %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "unreviewed")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("unreviewed discard file should be gone when all=true: %v", err)
	}
	_ = unreviewedMedia
	_ = reviewedMedia
}

// Accepting a discard takes back what passing it taught, and leaves what the card's other passed
// results taught.
func TestAcceptingADiscardUnlearnsOnlyIt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }})
	learnt := func(card int64) (phrases string, choices int) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT (SELECT coalesce(group_concat(phrase,','),'') FROM
				(SELECT phrase FROM taste_asks WHERE account_id=?1 AND source='dream:'||?2 ORDER BY phrase)),
				(SELECT count(*) FROM taste_choices x JOIN dream_cards c ON c.rating_id=x.rating_id WHERE c.id=?2)`, a.ID, card).Scan(&phrases, &choices)
		}); err != nil {
			t.Fatal(err)
		}
		return phrases, choices
	}
	pass := func(vote func(ids []int64) wire.Feedback) (card int64, ids []int64) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
			card = dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil, nil})
			if ids, err = resultIDs(ctx, tx, card, a.ID); err != nil {
				return err
			}
			for i, tags := range []string{`["clown","street"]`, `["harbour","street"]`} {
				if _, err := tx.ExecContext(ctx, "UPDATE media SET tags=? WHERE id=?", tags, ids[i]); err != nil {
					return err
				}
			}
			_, err = s.Decide(ctx, tx, a.ID, card, vote(ids))
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return card, ids
	}
	accept := func(id int64) {
		t.Helper()
		if _, err := s.AcceptDiscard(ctx, a, wire.Named{ID: id}); err != nil {
			t.Fatal(err)
		}
	}
	card, ids := pass(func([]int64) wire.Feedback { return wire.Feedback{Action: "dislike", Reason: "taste"} })
	for i, want := range []string{"clown,harbour,street", "harbour,street", ""} {
		if i > 0 {
			accept(ids[i-1])
		}
		if got, _ := learnt(card); got != want {
			t.Errorf("after accepting %d results the card teaches %q, want %q", i, got, want)
		}
	}
	card, ids = pass(func(ids []int64) wire.Feedback {
		return wire.Feedback{Action: "rate", Ratings: map[int64]float64{ids[0]: -1, ids[1]: -.5}}
	})
	accept(ids[0])
	if _, choices := learnt(card); choices != 1 {
		t.Errorf("accepting one of two rated discards left %d ratings, want 1", choices)
	}
}

// Accepting a discard takes back the verdict its pass set, never one the person gave the result since.
func TestAcceptingADiscardKeepsALaterVerdict(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }})
	for name, test := range map[string]struct {
		since []string
		want  string
	}{
		"none since":               {nil, "neutral"},
		"liked since":              {[]string{"star"}, "star"},
		"disliked again since":     {[]string{"star", "hide"}, "hide"},
		"taken back to no opinion": {[]string{"neutral"}, "neutral"},
	} {
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil, nil})
			ids, err := resultIDs(ctx, tx, card, a.ID)
			if err != nil {
				return err
			}
			id = ids[0]
			_, err = s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "dislike", Reason: "taste"})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if item, err := db.Items.Media(ctx, a.ID, id); err != nil || item.Verdict != "hide" {
			t.Fatalf("%s: passing left the result %q: %v", name, item.Verdict, err)
		}
		for _, verdict := range test.since {
			if _, _, err := db.Items.Rate(ctx, a.ID, id, &verdict); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.AcceptDiscard(ctx, a, wire.Named{ID: id}); err != nil {
			t.Fatal(err)
		}
		if item, err := db.Items.Media(ctx, a.ID, id); err != nil || item.Verdict != test.want || item.Hidden {
			t.Errorf("%s: the accepted result is %q, hidden %v, want %q: %v", name, item.Verdict, item.Hidden, test.want, err)
		}
	}
}
