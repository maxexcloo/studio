package dream

import (
	"database/sql"
	"testing"
)

// A new idea takes the medium and composition Dream's latest ideas have had least of.
func TestIdeasVaryTheirMediumAndComposition(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for range 6 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single','image','decided','p','fixture',0,'explore',json_object('medium',?,'framing',?))`,
				a.ID, ideaMedia[0].value, ideaFramings[0].value); err != nil {
				return err
			}
		}
		rng := seeded()
		for range 20 {
			l, err := drawLook(ctx, tx, a.ID, true, false, true, rng)
			if err != nil {
				return err
			}
			if l.Medium == ideaMedia[0].value || l.Framing == ideaFramings[0].value || l.Action == "" || l.Lighting == "" || l.Setting == "" || l.Mood == "" || l.Subject == "" {
				t.Fatalf("a look the latest ideas overused came again, or none was drawn: %+v", l)
			}
		}
		if l, err := drawLook(ctx, tx, a.ID, false, false, false, rng); err != nil || (l != look{Framing: l.Framing, Action: l.Action, Expression: l.Expression, Gaze: l.Gaze}) || l.Framing == "" || l.Action == "" || l.Expression == "" || l.Gaze == "" {
			t.Fatalf("a taste idea keeps its basis's look but takes a composition, action, expression and gaze: %+v %v", l, err)
		}
		if l, err := drawLook(ctx, tx, a.ID, false, true, false, rng); err != nil || (l != look{Framing: l.Framing, Expression: l.Expression, Gaze: l.Gaze}) {
			t.Fatalf("a project's idea takes only a composition, expression and gaze: %+v %v", l, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
