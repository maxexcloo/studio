package dream

import (
	"database/sql"
	"testing"
	"time"
)

// Today's mix counts the cards made today by group; a Love card and yesterday's cards stay out.
func TestMadeTodaySplitsTheMix(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	now := time.Now()
	var got map[string]split
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, c := range []struct {
			kind, source string
			at           time.Time
		}{
			{"image", "explore", now}, {"image", "taste", now}, {"image", "comparison", now}, {"image", "love", now},
			{"video", "animate", now}, {"image", "explore", now.AddDate(0, 0, -1)},
		} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single',?,'ready','p','r',?,?)`, a.ID, c.kind, c.at.UnixMilli(), c.source); err != nil {
				return err
			}
		}
		var err error
		got, err = madeToday(ctx, tx, a.ID, now)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got["image"] != (split{New: 2, Comparison: 1}) || got["video"] != (split{Existing: 1}) {
		t.Errorf("today's mix: %+v", got)
	}
}
