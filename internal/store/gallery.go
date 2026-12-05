package store

import (
	"context"
	"database/sql"
	"strings"
	"time"
)

type GalleryFilter struct {
	Source     string   `json:"source,omitempty"`
	Review     string   `json:"review,omitempty"`
	Favourite  *bool    `json:"favourite,omitempty"`
	Viewed     *bool    `json:"viewed,omitempty"`
	Collection string   `json:"collection,omitempty"`
	Kind       string   `json:"kind,omitempty"`
	Models     []string `json:"models,omitempty"`
	Verdict    string   `json:"verdict,omitempty"`
	From       *int64   `json:"from,omitempty"`
	Until      *int64   `json:"until,omitempty"`
	Set        string   `json:"set,omitempty"`
	Video      *bool    `json:"hasVideo,omitempty"`
	Trash      bool     `json:"trash,omitempty"`
	Search     string   `json:"q,omitempty"`
	Sort       string   `json:"sort,omitempty"`
}

type GalleryPosition struct {
	Time int64
	ID   int64
}

func (s *Store) Gallery(ctx context.Context, account int64, filter GalleryFilter, cursor *GalleryPosition, limit int) ([]Media, error) {
	where, args := galleryWhere(account, filter)
	add := func(clause string, values ...any) { where = append(where, clause); args = append(args, values...) }
	direction, comparison := " DESC", "<"
	if filter.Sort == "oldest" {
		direction, comparison = " ASC", ">"
	}
	if cursor != nil {
		add("(created_at, id) "+comparison+" (?, ?)", cursor.Time, cursor.ID)
	}
	args = append(args, limit)
	return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media WHERE "+strings.Join(where, " AND ")+
		" ORDER BY created_at"+direction+", id"+direction+" LIMIT ?", args...)
}

func galleryWhere(account int64, filter GalleryFilter) ([]string, []any) {
	where := []string{"account_id = ?", "hidden = 0", "(deleted_at IS NOT NULL) = ?"}
	args := []any{account, filter.Trash}
	add := func(clause string, values ...any) {
		where = append(where, clause)
		args = append(args, values...)
	}
	if filter.Source != "" {
		add("source=?", filter.Source)
	}
	if filter.Review != "" {
		add("review=?", filter.Review)
	}
	if filter.Favourite != nil {
		add("favourite=?", *filter.Favourite)
	}
	if filter.Viewed != nil {
		add("(viewed_at IS NOT NULL)=?", *filter.Viewed)
	}
	if filter.Collection != "" {
		add("EXISTS (SELECT 1 FROM gallery_collection_media cm WHERE cm.account_id=media.account_id AND cm.collection_id=? AND cm.media_id=media.id)", filter.Collection)
	}
	if filter.Kind != "" {
		add("kind = ?", filter.Kind)
	}
	if len(filter.Models) > 0 {
		add("model IN (?" + strings.Repeat(",?", len(filter.Models)-1) + ")")
		for _, model := range filter.Models {
			args = append(args, model)
		}
	}
	if filter.Verdict != "" {
		add("verdict = ?", filter.Verdict)
	}
	if filter.From != nil {
		add("created_at >= ?", *filter.From)
	}
	if filter.Until != nil {
		add("created_at < ?", *filter.Until)
	}
	if filter.Set != "" {
		add("set_id = ?", filter.Set)
	}
	if filter.Video != nil {
		add(`(kind = 'video' OR (set_id <> '' AND EXISTS (
			SELECT 1 FROM media AS video WHERE video.account_id = media.account_id AND video.set_id = media.set_id
			AND video.hidden = 0 AND video.kind = 'video' AND (video.deleted_at IS NOT NULL) = (media.deleted_at IS NOT NULL)
		))) = ?`, *filter.Video)
	}
	if words := strings.Fields(filter.Search); len(words) > 0 {
		for i, word := range words {
			words[i] = `"` + strings.ReplaceAll(word, `"`, `""`) + `"`
		}
		add("id IN (SELECT rowid FROM media_search WHERE media_search MATCH ?)", strings.Join(words, " AND "))
	}

	return where, args
}

func (s *Store) Versions(ctx context.Context, account, item int64) ([]Media, error) {
	return s.galleryRows(ctx, `
		WITH RECURSIVE parents(id,parent_id) AS (
			SELECT id,parent_id FROM media WHERE id = ? AND account_id = ?
			UNION
			SELECT m.id,m.parent_id FROM media m JOIN parents p ON p.parent_id = m.id WHERE m.account_id = ?
		), family(id) AS (
			SELECT id FROM parents
			UNION
			SELECT m.id FROM media m JOIN family p ON p.id = m.parent_id WHERE m.account_id = ?
		)
		SELECT `+mediaColumns+` FROM media WHERE id IN (SELECT id FROM family) AND hidden = 0 AND deleted_at IS NULL
		ORDER BY created_at, id`, item, account, account, account)
}

func (s *Store) galleryRows(ctx context.Context, query string, args ...any) ([]Media, error) {
	rows, err := s.read.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Media{}
	for rows.Next() {
		item, err := scanMedia(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) EditMedia(ctx context.Context, account, id int64, title, notes *string) (Media, error) {
	return scanMedia(s.write.QueryRowContext(ctx, `UPDATE media SET title = coalesce(?,title), notes = coalesce(?,notes)
		WHERE account_id = ? AND id = ? RETURNING `+mediaColumns, title, notes, account, id))
}

// A nil verdict undoes the latest change for this item.
func (s *Store) Verdict(ctx context.Context, account, id int64, verdict *string) (Media, error) {
	var item Media
	err := s.Write(ctx, func(tx *sql.Tx) error {
		var err error
		item, err = setVerdict(ctx, tx, account, id, verdict)
		return err
	})
	return item, err
}

func setVerdict(ctx context.Context, tx *sql.Tx, account, id int64, verdict *string) (Media, error) {
	item, err := scanMedia(tx.QueryRowContext(ctx, "SELECT "+mediaColumns+" FROM media WHERE account_id=? AND id=?", account, id))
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
	item.Verdict = next
	_, err = tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", next, id)
	return item, err
}

type GallerySet struct {
	ID       string `json:"id"`
	Members  int    `json:"members"`
	HasVideo bool   `json:"hasVideo"`
	Latest   int64  `json:"latest"`
	// Cover is the newest visible item, the first the set's media list shows.
	Cover int64 `json:"cover,omitempty"`
}

func (s *Store) Sets(ctx context.Context, account int64, before string, limit int) ([]GallerySet, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT set_id,count(*),max(kind='video'),max(created_at),
		(SELECT id FROM media AS cover WHERE cover.account_id=media.account_id AND cover.set_id=media.set_id
			AND cover.hidden=0 AND cover.deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1) FROM media
		WHERE account_id=? AND hidden=0 AND deleted_at IS NULL AND set_id>? GROUP BY set_id ORDER BY set_id LIMIT ?`, account, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []GallerySet{}
	for rows.Next() {
		var set GallerySet
		if err := rows.Scan(&set.ID, &set.Members, &set.HasVideo, &set.Latest, &set.Cover); err != nil {
			return nil, err
		}
		result = append(result, set)
	}
	return result, rows.Err()
}
