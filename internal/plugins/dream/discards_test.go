package dream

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
)

func TestDeleteDiscardsKeepsWhatThePassTaught(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	root := t.TempDir()
	files, err := media.New(root, db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "x"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil), Media: files, Publish: func(int64, string, any) error { return nil }}
	var card int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		card = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
		if _, err := tx.Exec("UPDATE dream_cards SET format='single',members=1,source='explore' WHERE id=?", card); err != nil {
			return err
		}
		_, err := s.decide(ctx, tx, a.ID, card, feedback{Action: "dislike", Reason: "taste"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	plugin.Handle(s.deleteDiscards).Serve(w, httptest.NewRequestWithContext(ctx, "POST", "/discards/delete", nil), a)
	if w.Code != 200 || w.Body.String() != "{\"deleted\":1}\n" {
		t.Fatalf("Delete Discards: %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "x")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the discard's file should be gone: %v", err)
	}
	var judged tally
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		m, err := readMix(ctx, tx, a.ID, "image")
		judged = m.judged["model:a"]
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if judged != (tally{0, 1}) {
		t.Errorf("Dream should still count the pass: %+v", judged)
	}
	undoW := httptest.NewRecorder()
	undoR := httptest.NewRequestWithContext(ctx, "POST", "/cards/"+strconv.FormatInt(card, 10)+"/undo", nil)
	undoR.SetPathValue("id", strconv.FormatInt(card, 10))
	plugin.Handle(s.undo).Serve(undoW, undoR, a)
	if undoW.Code != 409 {
		t.Errorf("undoing a card whose discards were deleted should conflict, got %d: %s", undoW.Code, undoW.Body.String())
	}
}
