package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"
)

type MediaMarks struct {
	Favourite  *bool   `json:"favourite,omitempty"`
	Viewed     *bool   `json:"viewed,omitempty"`
	Review     *string `json:"review,omitempty"`
	ReviewNote *string `json:"reviewNote,omitempty"`
}

func (s *Store) MarkMedia(ctx context.Context, account, id int64, marks MediaMarks) (Media, error) {
	return markMedia(ctx, s.write, account, id, marks)
}

func markMedia(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account, id int64, marks MediaMarks) (Media, error) {
	return scanMedia(db.QueryRowContext(ctx, `UPDATE media SET favourite=coalesce(?1,favourite),
		viewed_at=CASE ?2 WHEN true THEN coalesce(viewed_at,?3) WHEN false THEN NULL ELSE viewed_at END,
		review=coalesce(?4,review),review_note=coalesce(?5,review_note)
		WHERE account_id=?6 AND id=?7 AND deleted_at IS NULL RETURNING `+mediaColumns,
		marks.Favourite, marks.Viewed, time.Now().UnixMilli(), marks.Review, marks.ReviewNote, account, id))
}

type GalleryDay struct {
	Day   string `json:"day"`
	Items int    `json:"items"`
}

func (s *Store) Timeline(ctx context.Context, account int64, filter GalleryFilter) ([]GalleryDay, error) {
	where, args := galleryWhere(account, filter)
	rows, err := s.read.QueryContext(ctx, `SELECT date(created_at/1000,'unixepoch'),count(*) FROM media WHERE `+
		strings.Join(where, " AND ")+` GROUP BY 1 ORDER BY 1 DESC LIMIT 1024`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []GalleryDay{}
	for rows.Next() {
		var day GalleryDay
		if err := rows.Scan(&day.Day, &day.Items); err != nil {
			return nil, err
		}
		out = append(out, day)
	}
	return out, rows.Err()
}

type Collection struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

func (s *Store) Collections(ctx context.Context, account int64) ([]Collection, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT c.id,c.name,count(m.id) FROM gallery_collections c
	   LEFT JOIN gallery_collection_media r ON r.account_id=c.account_id AND r.collection_id=c.id
	   LEFT JOIN media m ON m.id=r.media_id AND m.deleted_at IS NULL AND m.hidden=0
	   WHERE c.account_id=? GROUP BY c.id,c.name ORDER BY c.name,c.id`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Collection{}
	for rows.Next() {
		var c Collection
		if err := rows.Scan(&c.ID, &c.Name, &c.Count); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) SaveCollection(ctx context.Context, account int64, c Collection, ids *[]int64) (Collection, error) {
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO gallery_collections VALUES (?,?,?)
		   ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name`, account, c.ID, c.Name); err != nil {
			return err
		}
		if ids != nil {
			if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media WHERE account_id=? AND collection_id=?`, account, c.ID); err != nil {
				return err
			}
			raw, _ := json.Marshal(*ids)
			result, err := tx.ExecContext(ctx, `INSERT INTO gallery_collection_media
			   SELECT ?1,?2,m.id FROM json_each(?3) j JOIN media m ON m.id=j.value
			   WHERE m.account_id=?1 AND m.deleted_at IS NULL AND m.hidden=0`, account, c.ID, string(raw))
			if err != nil {
				return err
			}
			n, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if n != int64(len(*ids)) {
				return sql.ErrNoRows
			}
		}
		return tx.QueryRowContext(ctx, `SELECT count(*) FROM gallery_collection_media r JOIN media m ON m.id=r.media_id
		   WHERE r.account_id=? AND r.collection_id=? AND m.deleted_at IS NULL AND m.hidden=0`, account, c.ID).Scan(&c.Count)
	})
	return c, err
}

func (s *Store) DeleteCollection(ctx context.Context, account int64, id string) error {
	return s.write.QueryRowContext(ctx, `DELETE FROM gallery_collections WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}

func (s *Store) GalleryOwners(ctx context.Context, actor int64) ([]Account, error) {
	admin, err := s.Admin(ctx, actor)
	if err != nil {
		return nil, err
	}
	out := make([]Account, 0, len(admin.Accounts))
	for _, a := range admin.Accounts {
		out = append(out, Account{ID: a.ID, Name: a.Name, Role: a.Role, GroupID: a.GroupID})
	}
	return out, nil
}

// ReportMedia dislikes an item and marks it reported with the issue, together.
func (s *Store) ReportMedia(ctx context.Context, account, id int64, issue string) (Media, error) {
	var item Media
	err := s.Write(ctx, func(tx *sql.Tx) error {
		disliked, reported := "dislike", "reported"
		if _, err := setVerdict(ctx, tx, account, id, &disliked); err != nil {
			return err
		}
		var err error
		item, err = markMedia(ctx, tx, account, id, MediaMarks{Review: &reported, ReviewNote: &issue})
		return err
	})
	return item, err
}
