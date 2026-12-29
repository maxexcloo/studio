package worker

import (
	"database/sql"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// Today's mix counts the jobs the daily limit counts, by their card's group, so it adds up to
// Status's number: a comparison's every side, no failed job, no card without a job and none of
// yesterday's. An animation is a new video idea, as pacing counts it. Only a card whose job has started is on the way, and only a card that failed over a
// day ago lapses: the last card's job failed today.
func TestTodayCountsTheJobsTheLimitCounts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	now := time.Now()
	old := now.Add(-25 * time.Hour)
	var got map[string]wire.Split
	var used wire.Quota
	var counts wire.DeckCounts
	var lapsed []int64
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, c := range []struct {
			kind, source, status string
			at                   time.Time
			jobs                 []string
		}{
			{"image", "explore", "ready", now, []string{"done"}},
			{"image", "taste", "generating", now, []string{"queued"}},
			{"image", "comparison", "ready", now, []string{"done", "done", "failed"}},
			{"image", "revisit", "pending", now, nil},
			{"video", "animate", "ready", now, []string{"done"}},
			{"image", "explore", "failed", now, []string{"failed"}},
			{"image", "explore", "failed", old, nil},
			{"image", "explore", "failed", old, []string{"failed"}},
		} {
			var card int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single',?,?,'p','r',?,?) RETURNING id`, a.ID, c.kind, c.status, c.at.UnixMilli(), c.source).Scan(&card); err != nil {
				return err
			}
			for _, status := range c.jobs {
				if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (?,?,'m','{}',?,?,?)`,
					a.ID, c.kind, status, c.at.UnixMilli(), now.UnixMilli()); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,last_insert_rowid())", card); err != nil {
					return err
				}
			}
		}
		var err error
		if got, err = deck.MadeToday(ctx, tx, a.ID, now); err != nil {
			return err
		}
		if used, err = s.Allowance(ctx, tx, a.ID, wire.Personal{}, "image", now); err != nil {
			return err
		}
		if counts, err = s.deck.Deck(ctx, tx, a.ID); err != nil {
			return err
		}
		lapsed, err = lapsedFailures(ctx, tx, a.ID, now)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got["image"] != (wire.Split{New: 2, Comparison: 2}) || got["video"] != (wire.Split{New: 1}) || used.Used != 4 {
		t.Errorf("today's mix %+v beside %d used", got, used.Used)
	}
	if counts.Image.Pending != 1 {
		t.Errorf("%d images on the way, want the one whose job has started", counts.Image.Pending)
	}
	if !slices.Equal(lapsed, []int64{7}) {
		t.Errorf("lapsed failures %v, want the one with nothing begun in a day", lapsed)
	}
}
