package items

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
)

type MediaMarks struct {
	Viewed *bool   `json:"viewed,omitempty"`
	Review *string `json:"review,omitempty"`
}

func (s *Store) MarkMedia(ctx context.Context, account, id int64, marks MediaMarks) (Media, error) {
	return markMedia(ctx, s.db.WriteDB, account, id, marks)
}

func markMedia(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account, id int64, marks MediaMarks) (Media, error) {
	return scanMedia(db.QueryRowContext(ctx, `UPDATE media SET viewed_at=CASE ?1 WHEN true THEN coalesce(viewed_at,?2) WHEN false THEN NULL ELSE viewed_at END,
		review=coalesce(?3,review)
		WHERE account_id=?4 AND id=?5 AND deleted_at IS NULL RETURNING `+mediaReturning,
		marks.Viewed, time.Now().UnixMilli(), marks.Review, account, id))
}

// MarkViewed marks ids as viewed and moves pending review items to reviewed in one write, or takes
// both back when viewed is false, returning the updated item IDs.
func (s *Store) MarkViewed(ctx context.Context, account int64, ids []int64, viewed bool) ([]int64, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	from, to := "pending", "reviewed"
	if !viewed {
		from, to = to, from
	}
	raw, _ := json.Marshal(ids)
	rows, err := s.db.WriteDB.QueryContext(ctx, `UPDATE media
		SET viewed_at=CASE WHEN ?4 THEN coalesce(viewed_at,?1) END,
			review=CASE review WHEN ?5 THEN ?6 ELSE review END
		WHERE account_id=?2 AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?3))
		RETURNING id`, time.Now().UnixMilli(), account, string(raw), viewed, from, to)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		return id, rows.Scan(&id)
	})
}

// ReportMedia records an item's issue, marks it reviewed and takes off any like, together.
func (s *Store) ReportMedia(ctx context.Context, account, id int64, issue string) (Media, error) {
	return scanMedia(s.db.WriteDB.QueryRowContext(ctx, `UPDATE media SET issue=?1, review='reviewed', verdict=CASE verdict WHEN 'star' THEN 'neutral' ELSE verdict END
		WHERE account_id=?2 AND id=?3 AND deleted_at IS NULL RETURNING `+mediaReturning, issue, account, id))
}

// ArchiveUnrated archives up to limit composer and MCP results made before `before` that nobody
// rated, reviewed, kept or used: no collection, comparison, trail, storyboard, character, job or pinned reference, or version holds
// them. Archived items leave the gallery but for its Archived view, and a rating brings one back.
// It returns the archived IDs by account.
func (s *Store) ArchiveUnrated(ctx context.Context, before int64, limit int) (map[int64][]int64, error) {
	out := map[int64][]int64{}
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE media SET review='archived' WHERE id IN (
			SELECT id FROM media WHERE review='pending' AND verdict='neutral' AND hidden=0 AND deleted_at IS NULL
				AND origin IN ('composer','mcp') AND created_at > 0 AND created_at < ?1
				AND origin_ref NOT LIKE 'trail:%' AND origin_ref NOT LIKE 'storyboard:%'
				AND NOT EXISTS (SELECT 1 FROM gallery_collection_media c WHERE c.media_id=media.id)
				AND NOT EXISTS (SELECT 1 FROM job_references r WHERE r.media_id=media.id)
				AND NOT EXISTS (SELECT 1 FROM reference_assets r WHERE r.media_id=media.id)
				AND NOT EXISTS (SELECT 1 FROM characters ch WHERE ch.face=media.id OR ch.body=media.id OR ch.scene=media.id OR ch.angle=media.id OR ch.expressions=media.id OR ch.turnaround=media.id)
				AND NOT EXISTS (SELECT 1 FROM media v WHERE v.parent_id=media.id)
				AND NOT `+Compared+`
			LIMIT ?2) RETURNING account_id, id`, before, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var account, id int64
			if err := rows.Scan(&account, &id); err != nil {
				return err
			}
			out[account] = append(out[account], id)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		// The gallery's counts leave archived items out, and review alone doesn't move the revision they are kept by.
		for account := range out {
			if err := characters.CountAgain(ctx, tx, account); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

// SetHidden hides an account's items from its gallery or shows them there, answering those it changed.
func SetHidden(ctx context.Context, tx *sql.Tx, account int64, hidden bool, ids ...int64) ([]int64, error) {
	raw, _ := json.Marshal(ids)
	rows, err := tx.QueryContext(ctx, `UPDATE media SET hidden=?1 WHERE account_id=?2 AND hidden<>?1 AND id IN (SELECT value FROM json_each(?3)) RETURNING id`,
		hidden, account, string(raw))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

// Retitle gives the items that origin and ref asked for its new title.
func Retitle(ctx context.Context, tx *sql.Tx, account int64, origin, ref, title string) error {
	_, err := tx.ExecContext(ctx, "UPDATE media SET origin_detail=? WHERE account_id=? AND origin=? AND origin_ref=?", title, account, origin, ref)
	return err
}
