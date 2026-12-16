package dream

import (
	"database/sql"
	"testing"
)

// A new idea takes the medium and composition Dream's latest ideas have had least of, and a medium
// that keeps poorly gets fewer turns.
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
			medium, framing, err := drawLook(ctx, tx, a.ID, true, rng)
			if err != nil {
				return err
			}
			if medium == ideaMedia[0].value || framing == ideaFramings[0].value {
				t.Fatalf("a look the latest ideas overused came again: %q %q", medium, framing)
			}
		}
		if medium, framing, err := drawLook(ctx, tx, a.ID, false, rng); err != nil || medium != "" || framing == "" {
			t.Fatalf("a taste idea keeps its basis's medium but takes a composition: %q %q %v", medium, framing, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
