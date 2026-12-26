package dream

import (
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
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
				a.ID, prompts.Media.Values[0], prompts.Compositions.Values[0]); err != nil {
				return err
			}
		}
		rng := seeded()
		for range 20 {
			l, err := drawLook(ctx, tx, a.ID, true, false, true, nil, rng)
			if err != nil {
				return err
			}
			if l.Medium == prompts.Media.Values[0] || l.Framing == prompts.Compositions.Values[0] || l.Action == "" || l.Lighting == "" || l.Setting == "" || l.Mood == "" || l.Subject == "" {
				t.Fatalf("a look the latest ideas overused came again, or none was drawn: %+v", l)
			}
		}
		if l, err := drawLook(ctx, tx, a.ID, false, false, false, nil, rng); err != nil || (l != look{Framing: l.Framing, Action: l.Action, Expression: l.Expression, Gaze: l.Gaze}) || l.Framing == "" || l.Action == "" || l.Expression == "" || l.Gaze == "" {
			t.Fatalf("a taste idea keeps its basis's look but takes a composition, action, expression and gaze: %+v %v", l, err)
		}
		if l, err := drawLook(ctx, tx, a.ID, false, true, false, nil, rng); err != nil || (l != look{Framing: l.Framing, Expression: l.Expression, Gaze: l.Gaze}) {
			t.Fatalf("a project's idea takes only a composition, expression and gaze: %+v %v", l, err)
		}
		avoid := []string{"low angle", "high angle", "anime"}
		for range 40 {
			l, err := drawLook(ctx, tx, a.ID, true, false, true, avoid, rng)
			if err != nil {
				return err
			}
			if excluded(l.Framing, avoid) || excluded(l.Medium, avoid) {
				t.Fatalf("drawLook picked an avoided option: %+v", l)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
