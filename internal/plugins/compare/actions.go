package compare

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

type titleForm struct {
	named
	Title string `json:"title"`
}

func (s *service) edit(ctx context.Context, a accounts.Account, in titleForm) (plugin.None, error) {
	title := strings.TrimSpace(in.Title)
	if title == "" || utf8.RuneCountInString(title) > 200 {
		return plugin.None{}, errInput
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE comparisons SET title=?
			WHERE account_id=? AND id=? AND archived_at IS NULL RETURNING id`, title, a.ID, in.ID).Scan(&in.ID)
	})
	if err == nil {
		s.changed(a.ID, in.ID, "edited")
	}
	return plugin.None{}, plugin.Missing(err, notFound)
}

func (s *service) archive(ctx context.Context, a accounts.Account, in named) (plugin.None, error) {
	return s.setArchive(ctx, a, in, true)
}

func (s *service) restore(ctx context.Context, a accounts.Account, in named) (plugin.None, error) {
	return s.setArchive(ctx, a, in, false)
}

func (s *service) setArchive(ctx context.Context, a accounts.Account, in named, archive bool) (plugin.None, error) {
	action := "restored"
	var stamp *int64
	if archive {
		now := time.Now().UnixMilli()
		stamp, action = &now, "archived"
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE comparisons SET archived_at=?
			WHERE account_id=? AND id=? AND (archived_at IS NULL)=? RETURNING id`, stamp, a.ID, in.ID, archive).Scan(&in.ID)
	})
	if err == nil {
		s.changed(a.ID, in.ID, action)
	}
	return plugin.None{}, plugin.Missing(err, notFound)
}

type pickForm struct {
	named
	MediaID *int64 `json:"mediaId"`
}

// pick makes one of a comparison's results its winner, in place of any earlier pick: it likes the
// winner and takes the like from the other results, so Taste learns as from any like. Without a
// result it clears the pick, taking the like from the winner. One that changes nothing says nothing,
// and leaves the pick its time.
func (s *service) pick(ctx context.Context, a accounts.Account, in pickForm) (plugin.None, error) {
	var changed []items.Media
	var same bool
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var winner sql.NullInt64
		if err := tx.QueryRowContext(ctx, "SELECT winner_id FROM comparisons WHERE account_id=? AND id=? AND archived_at IS NULL", a.ID, in.ID).Scan(&winner); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT m.id,m.verdict FROM comparisons c JOIN comparison_variants v ON v.comparison_id=c.id
			LEFT JOIN jobs j ON j.id=v.job_id JOIN json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value
			WHERE c.id=? AND NOT m.hidden AND m.deleted_at IS NULL`, in.ID)
		if err != nil {
			return err
		}
		results, err := database.Collect(rows, func(rows *sql.Rows) (items.Media, error) {
			var m items.Media
			return m, rows.Scan(&m.ID, &m.Verdict)
		})
		if err != nil {
			return err
		}
		var picked any
		if in.MediaID != nil {
			if !slices.ContainsFunc(results, func(m items.Media) bool { return m.ID == *in.MediaID }) {
				return sql.ErrNoRows
			}
			picked = time.Now().UnixMilli()
		}
		for _, m := range results {
			next := "neutral"
			if in.MediaID != nil && m.ID == *in.MediaID {
				next = "star"
			} else if m.Verdict != "star" || in.MediaID == nil && m.ID != winner.Int64 {
				continue
			}
			if m.Verdict == next {
				continue
			}
			m, err := items.SetVerdict(ctx, tx, a.ID, m.ID, &next)
			if err != nil {
				return err
			}
			changed = append(changed, m)
		}
		if same = len(changed) == 0 && winner.Valid == (in.MediaID != nil) && (in.MediaID == nil || winner.Int64 == *in.MediaID); same {
			return nil
		}
		_, err = tx.ExecContext(ctx, "UPDATE comparisons SET winner_id=?,picked_at=? WHERE id=?", in.MediaID, picked, in.ID)
		return err
	})
	if err != nil || same {
		return plugin.None{}, plugin.Missing(err, notFound)
	}
	for _, m := range changed {
		items.MediaVerdict.Publish(s.Publish, a.ID, m)
	}
	s.changed(a.ID, in.ID, "picked")
	return plugin.None{}, nil
}
