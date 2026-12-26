package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *service) enqueue(ctx context.Context, tx *sql.Tx, account int64, entries []embedding) error {
	if len(entries) == 0 || s.embedder == nil {
		return nil
	}
	payload := make([][2]string, 0, len(entries))
	for _, e := range entries {
		payload = append(payload, [2]string{e.key, e.text})
	}
	raw, _ := json.Marshal(payload)
	_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO taste_work(account_id,key,text)
		SELECT ?1,j.value->>0,j.value->>1 FROM json_each(?2) j
		WHERE NOT EXISTS (SELECT 1 FROM taste_vectors WHERE account_id=?1 AND key=j.value->>0)`,
		account, string(raw))
	return err
}

func (s *service) stage(ctx context.Context) (bool, error) {
	type dirty struct {
		account int64
		sample
	}
	var waiting bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM taste_dirty)").Scan(&waiting)
	})
	if err != nil || !waiting {
		return false, err
	}
	var items []dirty
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT d.account_id,d.media_id,coalesce(m.prompt,''),coalesce(m.title,''),
			coalesce(m.kind,''),coalesce(m.path,''),coalesce(m.caption,''),coalesce(m.tags,'[]') FROM taste_dirty d
			LEFT JOIN media m ON m.id=d.media_id AND m.account_id=d.account_id AND m.deleted_at IS NULL
			ORDER BY d.rowid LIMIT 32`)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (dirty, error) {
			var item dirty
			var tags string
			err := rows.Scan(&item.account, &item.id, &item.prompt, &item.title, &item.kind, &item.path, &item.caption, &tags)
			item.setTags(tags)
			return item, err
		})
		if err != nil {
			return err
		}
		for _, item := range items {
			var entries []embedding
			if item.kind != "" {
				entries = append(entries, s.entry(item.sample))
			}
			if err := s.enqueue(ctx, tx, item.account, entries); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM taste_dirty WHERE account_id=? AND media_id=?", item.account, item.id); err != nil {
				return err
			}
		}
		return nil
	})
	return len(items) > 0, err
}

func (s *service) next(ctx context.Context) (int64, []embedding, error) {
	var account int64
	var batch []embedding
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		// The subquery finds whose work is due first once; joined instead, it ran again for every waiting row.
		rows, err := tx.QueryContext(ctx, `SELECT account_id,key,text,attempts FROM taste_work
			WHERE due<=?1 AND account_id=(SELECT account_id FROM taste_work WHERE due<=?1 ORDER BY due,rowid LIMIT 1)
			ORDER BY due,rowid LIMIT 16`, now)
		if err != nil {
			return err
		}
		batch, err = store.Collect(rows, func(rows *sql.Rows) (embedding, error) {
			var item embedding
			err := rows.Scan(&account, &item.key, &item.text, &item.attempts)
			return item, err
		})
		return err
	})
	return account, batch, err
}

func (s *service) worker(ctx context.Context) {
	if err := s.dropStale(ctx); err != nil {
		slog.Warn("clear Taste's embedding work", "error", err)
	}
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	for ctx.Err() == nil {
		worked, next, err := s.cycle(ctx)
		if err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("Taste background work", "error", err)
			next = time.Now().Add(5 * time.Second)
		}
		if worked && err == nil {
			continue
		}
		var due <-chan time.Time
		if !next.IsZero() {
			timer.Reset(time.Until(next))
			due = timer.C
		}
		select {
		case <-ctx.Done():
			return
		case <-s.wake:
		case <-due:
		}
		timer.Stop()
	}
}

// dropStale forgets the work queued for another embedding model, or for any while there is none: its
// keys name that model, and what is still wanted is queued again under this one's.
func (s *service) dropStale(ctx context.Context) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		if s.embedder == nil {
			_, err := tx.ExecContext(ctx, "DELETE FROM taste_work")
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT key,text FROM taste_work")
		if err != nil {
			return err
		}
		queued, err := store.Collect(rows, func(rows *sql.Rows) (embedding, error) {
			var item embedding
			err := rows.Scan(&item.key, &item.text)
			return item, err
		})
		if err != nil {
			return err
		}
		for _, item := range queued {
			if item.key != s.key(item.text) {
				if _, err := tx.ExecContext(ctx, "DELETE FROM taste_work WHERE key=?", item.key); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func (s *service) cycle(ctx context.Context) (bool, time.Time, error) {
	heard, err := s.hear(ctx)
	if err != nil {
		return false, time.Time{}, err
	}
	staged, err := s.stage(ctx)
	if err != nil {
		return false, time.Time{}, err
	}
	staged = staged || heard
	account, batch, err := s.next(ctx)
	if err != nil {
		return staged, time.Time{}, err
	}
	if len(batch) == 0 {
		if staged {
			return true, time.Time{}, nil
		}
		// Tidy-ups wait until nothing else is to do.
		tidied, next, err := s.tidyNext(ctx)
		if tidied || err != nil {
			return tidied, time.Time{}, err
		}
		var due *int64
		err = s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT min(due) FROM taste_work WHERE due<?", int64(math.MaxInt64)).Scan(&due)
		})
		if err != nil {
			return false, time.Time{}, err
		}
		if due != nil && (next.IsZero() || time.UnixMilli(*due).Before(next)) {
			next = time.UnixMilli(*due)
		}
		return false, next, nil
	}
	switch err := s.fill(ctx, account, batch); {
	case err == nil:
		vectorsUpdated.Publish(s.Publish, account, struct{}{})
		return true, time.Time{}, nil
	case errors.Is(err, errBusy):
		// The batch waits for Background's next turn without counting against it.
		return true, time.Time{}, nil
	default:
		slog.Warn("embed Taste's examples; they wait to be tried again", "account", account, "error", err)
	}
	return true, time.Time{}, s.later(ctx, account, batch)
}

// later backs off a batch that failed. A text a cloud model has refused six times is given up.
func (s *service) later(ctx context.Context, account int64, batch []embedding) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, item := range batch {
			due := time.Now().Add(time.Second << min(item.attempts+1, 8)).UnixMilli()
			if item.attempts >= 5 && radiance.CloudModel(s.model) {
				due = math.MaxInt64
			}
			if _, err := tx.ExecContext(ctx, `UPDATE taste_work SET attempts=attempts+1,due=? WHERE account_id=? AND key=?`,
				due, account, item.key); err != nil {
				return err
			}
		}
		return nil
	})
}
