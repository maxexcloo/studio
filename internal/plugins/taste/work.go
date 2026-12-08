package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *service) candidates(ctx context.Context, account int64, ids []int64) ([]sample, error) {
	input, _ := json.Marshal(ids)
	var items []sample
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT media.id, coalesce(prompt,''),coalesce(title,''),coalesce(model,''),coalesce(kind,''),coalesce(path,''),coalesce(caption,''),coalesce(tags,'[]')
			FROM (SELECT value AS id,min(key) AS sort FROM json_each(?) GROUP BY value) i
			LEFT JOIN media ON media.id=i.id AND media.account_id=? AND media.deleted_at IS NULL
			ORDER BY i.sort`, string(input), account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id *int64
			var item sample
			var tags string
			if err := rows.Scan(&id, &item.prompt, &item.title, &item.model, &item.kind, &item.path, &item.caption, &tags); err != nil {
				return err
			}
			if id == nil {
				return sql.ErrNoRows
			}
			item.id = *id
			item.setTags(tags)
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

func (s *service) enqueue(ctx context.Context, tx *sql.Tx, account int64, entries []embedding) error {
	if len(entries) == 0 {
		return nil
	}
	payload := make([][2]string, 0, len(entries))
	for _, e := range entries {
		payload = append(payload, [2]string{e.key, e.text})
	}
	raw, _ := json.Marshal(payload)
	_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO taste_work(account_id,key,text,path)
		SELECT ?1,j.value->>0,j.value->>1,'' FROM json_each(?2) j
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
		for rows.Next() {
			var item dirty
			var tags string
			if err = rows.Scan(&item.account, &item.id, &item.prompt, &item.title, &item.kind, &item.path, &item.caption, &tags); err != nil {
				rows.Close()
				return err
			}
			item.setTags(tags)
			items = append(items, item)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for _, item := range items {
			var entries []embedding
			if item.id == 0 {
				history, err := importedSamples(ctx, tx, item.account)
				if err != nil {
					return err
				}
				for _, h := range history {
					entries = append(entries, s.entry(h))
				}
			} else if item.kind != "" {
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
		rows, err := tx.QueryContext(ctx, `WITH first AS (
			SELECT account_id FROM taste_work WHERE due<=? ORDER BY due,rowid LIMIT 1
		) SELECT w.account_id,w.key,w.text,w.attempts FROM taste_work w JOIN first f ON f.account_id=w.account_id
		  WHERE w.due<=? ORDER BY w.due,w.rowid LIMIT 16`, now, now)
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

func (s *service) cycle(ctx context.Context) (bool, time.Time, error) {
	staged, err := s.stage(ctx)
	if err != nil {
		return false, time.Time{}, err
	}
	account, batch, err := s.next(ctx)
	if err != nil {
		return staged, time.Time{}, err
	}
	if len(batch) == 0 {
		if staged {
			return true, time.Time{}, nil
		}
		var due *int64
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT min(due) FROM taste_work").Scan(&due)
		})
		if err != nil || due == nil {
			return false, time.Time{}, err
		}
		return false, time.UnixMilli(*due), nil
	}
	switch err := s.fill(ctx, account, batch); {
	case err == nil:
		s.Publish(account, "vectors", nil)
		return true, time.Time{}, nil
	case errors.Is(err, errBusy):
		// The batch waits for Background's next turn without counting against it.
		return true, time.Time{}, nil
	}
	return true, time.Time{}, s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, item := range batch {
			due := time.Now().Add(time.Second << min(item.attempts+1, 8)).UnixMilli()
			if _, err := tx.ExecContext(ctx, `UPDATE taste_work SET attempts=attempts+1,due=? WHERE account_id=? AND key=?`,
				due, account, item.key); err != nil {
				return err
			}
		}
		return nil
	})
}
