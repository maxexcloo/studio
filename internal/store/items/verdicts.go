package items

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Rate sets an item's verdict, also answering the one it had, which a bulk Undo gives back. A nil
// verdict undoes the latest change for this item.
func (s *Store) Rate(ctx context.Context, account, id int64, verdict *string) (item Media, was string, err error) {
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT verdict FROM media WHERE account_id=? AND id=? AND deleted_at IS NULL", account, id).Scan(&was); err != nil {
			return err
		}
		var err error
		item, err = SetVerdict(ctx, tx, account, id, verdict)
		return err
	})
	return item, was, err
}

// Rated is what rating one of several items came to.
type Rated struct {
	Item Media
	Was  string
	// Err is sql.ErrNoRows for an item the account doesn't have.
	Err error
}

// RateAll is Rate for several items in one write, in their order.
func (s *Store) RateAll(ctx context.Context, account int64, ids []int64, verdict string) ([]Rated, error) {
	results := make([]Rated, len(ids))
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		for i, id := range ids {
			r := &results[i]
			err := tx.QueryRowContext(ctx, "SELECT verdict FROM media WHERE account_id=? AND id=? AND deleted_at IS NULL", account, id).Scan(&r.Was)
			if errors.Is(err, sql.ErrNoRows) {
				r.Err = err
				continue
			}
			if err != nil {
				return err
			}
			if r.Item, err = SetVerdict(ctx, tx, account, id, &verdict); err != nil {
				return err
			}
		}
		return nil
	})
	return results, err
}

// LikeImported likes an item imported from something its account liked, unless the account rated it
// already. The outside like taught Taste, so this one doesn't teach it again.
func (s *Store) LikeImported(ctx context.Context, account, id int64) (Media, bool, error) {
	liked := false
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches)
			SELECT id,verdict,?,0 FROM media WHERE id=? AND account_id=? AND verdict='neutral' AND deleted_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM media_verdicts WHERE media_id=media.id)`, time.Now().UnixMilli(), id, account)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil || n == 0 {
			return err
		}
		liked = true
		_, err = tx.ExecContext(ctx, "UPDATE media SET verdict='star' WHERE id=?", id)
		return err
	})
	if err != nil {
		return Media{}, false, err
	}
	item, err := s.Media(ctx, account, id)
	return item, liked, err
}

// SetVerdict records a media verdict inside a transaction, keeping its undo history.
func SetVerdict(ctx context.Context, tx *sql.Tx, account, id int64, verdict *string) (Media, error) {
	item, err := scanMedia(tx.QueryRowContext(ctx, selectMedia+" WHERE account_id=? AND id=? AND deleted_at IS NULL", account, id))
	if err != nil {
		return item, err
	}
	var next string
	if verdict == nil {
		err := tx.QueryRowContext(ctx, `DELETE FROM media_verdicts WHERE id =
			(SELECT id FROM media_verdicts WHERE media_id=? ORDER BY id DESC LIMIT 1) RETURNING previous`, id).Scan(&next)
		if err == sql.ErrNoRows {
			return item, nil
		}
		if err != nil {
			return item, err
		}
	} else {
		next = *verdict
		if next == item.Verdict {
			return item, nil
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous,created_at) VALUES (?,?,?)", id, item.Verdict, time.Now().UnixMilli()); err != nil {
			return item, err
		}
	}
	// Rating an archived item brings it back to the gallery.
	if item.Review == "archived" {
		item.Review = "reviewed"
	}
	item.Verdict = next
	_, err = tx.ExecContext(ctx, "UPDATE media SET verdict=?, review=? WHERE id=?", next, item.Review, id)
	return item, err
}

// Judge records the verdict a decision elsewhere gave an item, answering the one it replaced, or nil where
// it had that verdict. teaches is whether Taste learns from it. The item stays in the archive where it is
// there, as nobody rated it in the gallery.
func Judge(ctx context.Context, tx *sql.Tx, account, id int64, verdict string, teaches bool) (previous *string, err error) {
	var current string
	if err := tx.QueryRowContext(ctx, "SELECT verdict FROM media WHERE id=? AND account_id=?", id, account).Scan(&current); err != nil || current == verdict {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,?,?,?)", id, current, time.Now().UnixMilli(), teaches); err != nil {
		return nil, err
	}
	_, err = tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", verdict, id)
	return &current, err
}

// Unjudge takes back one record of an item's verdict, whichever it is, and gives the item previous again.
func Unjudge(ctx context.Context, tx *sql.Tx, id, record int64, previous string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM media_verdicts WHERE id=?", record); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", previous, id)
	return err
}
