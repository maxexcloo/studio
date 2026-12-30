package store

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"
)

// Background description reads visible media newest first: captions, titles and tags with a
// vision model, and image vectors with an embedding model. A failed item waits in gallery_retries.

const visibleMedia = "hidden = 0 AND deleted_at IS NULL"

func notRetrying(task string) string {
	return " AND NOT EXISTS (SELECT 1 FROM gallery_retries r WHERE r.media_id = media.id AND r.task = '" + task + "' AND r.due > ?)"
}

// Undescribed is the newest visible picture or video without a caption, else the newest whose caption was
// written under another version, or sql.ErrNoRows.
func (s *Store) Undescribed(ctx context.Context, version string) (Media, error) {
	now := time.Now().UnixMilli()
	item, err := scanMedia(s.ReadDB.QueryRowContext(ctx, selectMedia+" WHERE described = '' AND kind <> 'audio' AND "+visibleMedia+
		notRetrying("describe")+" ORDER BY id DESC LIMIT 1", now))
	if !errors.Is(err, sql.ErrNoRows) {
		return item, err
	}
	return scanMedia(s.ReadDB.QueryRowContext(ctx, selectMedia+" WHERE described <> ? AND kind <> 'audio' AND "+visibleMedia+
		notRetrying("describe")+" ORDER BY id DESC LIMIT 1", version, now))
}

// LastSampled is when a request of each kind last succeeded, over the samples kept (sampleDays).
func (s *Store) LastSampled(ctx context.Context, kinds ...string) (map[string]time.Time, error) {
	out := map[string]time.Time{}
	for _, kind := range kinds {
		var at sql.NullInt64
		if err := s.ReadDB.QueryRowContext(ctx, "SELECT max(created_at) FROM model_samples WHERE kind = ? AND succeeded", kind).Scan(&at); err != nil {
			return nil, err
		}
		if at.Valid {
			out[kind] = time.UnixMilli(at.Int64)
		}
	}
	return out, nil
}

// Unembedded lists the newest visible or staged pictures and videos without a vector: staged results awaiting a
// verdict are compared by their vectors before they are shown.
func (s *Store) Unembedded(ctx context.Context, limit int) ([]Media, error) {
	return s.galleryRows(ctx, selectPage+" WHERE embedded = 0 AND kind <> 'audio' AND deleted_at IS NULL AND (hidden = 0 OR set_id IS NOT NULL)"+
		notRetrying("embed")+
		" ORDER BY id DESC LIMIT ?", time.Now().UnixMilli(), limit)
}

// Described is the caption version an item was described under, empty without one, and sql.ErrNoRows once
// it is deleted.
func (s *Store) Described(ctx context.Context, id int64) (version string, err error) {
	err = s.ReadDB.QueryRowContext(ctx, "SELECT described FROM media WHERE id = ? AND deleted_at IS NULL", id).Scan(&version)
	return version, err
}

type Description struct {
	Title   string
	Caption string
	Tags    []string
}

// Describe saves what an item shows under a caption version, and titles it unless a person did.
func (s *Store) Describe(ctx context.Context, id int64, version string, d Description) (Media, error) {
	tags, err := json.Marshal(d.Tags)
	if err != nil {
		return Media{}, err
	}
	var m Media
	err = s.Write(ctx, func(tx *sql.Tx) error {
		m, err = scanMedia(tx.QueryRowContext(ctx, `UPDATE media SET caption = ?1, tags = ?2, described = ?3,
			title = CASE WHEN title = '' OR title_auto THEN ?4 ELSE title END,
			title_auto = CASE WHEN title = '' OR title_auto THEN ?4 <> '' ELSE 0 END WHERE id = ?5 RETURNING `+mediaReturning,
			d.Caption, string(tags), version, titleCase(d.Title), id))
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM gallery_retries WHERE media_id = ? AND task = 'describe'", id)
		return err
	})
	return m, err
}

// Outline gives an item the vision pass has not described or outlined yet a caption and tags
// written from its prompt, and the title unless a person or its source gave it one; the vision pass
// still describes it. It returns sql.ErrNoRows when there was nothing to fill.
func (s *Store) Outline(ctx context.Context, id int64, d Description) (Media, error) {
	tags, err := json.Marshal(d.Tags)
	if err != nil {
		return Media{}, err
	}
	return scanMedia(s.WriteDB.QueryRowContext(ctx, `UPDATE media SET caption = ?1, tags = ?2,
		title = iif((title = '' OR title_auto) AND ?3 <> '', ?3, title), title_auto = iif((title = '' OR title_auto) AND ?3 <> '', 1, title_auto)
		WHERE id = ?4 AND described = '' AND caption = '' RETURNING `+mediaReturning,
		d.Caption, string(tags), titleCase(d.Title), id))
}

// SaveVector keeps a unit-length vector for an item, returning sql.ErrNoRows if the item was deleted.
func (s *Store) SaveVector(ctx context.Context, item Media, model string, vector []float32) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO media_vectors(media_id, account_id, model, vector)
			SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM media WHERE id = ? AND deleted_at IS NULL)`,
			item.ID, item.AccountID, model, EncodeVector(vector), item.ID)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n == 0 {
			return sql.ErrNoRows
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM gallery_retries WHERE media_id = ? AND task = 'embed'", item.ID)
		return err
	})
}

// RetryLater backs off an item's task: a minute doubling with each attempt, given up after six.
func (s *Store) RetryLater(ctx context.Context, id int64, task string) error {
	_, err := s.WriteDB.ExecContext(ctx, `INSERT INTO gallery_retries(media_id, task, attempts, due)
		SELECT ?1, ?2, 1, ?3 + 60000 WHERE EXISTS (SELECT 1 FROM media WHERE id = ?1)
		ON CONFLICT(media_id, task) DO UPDATE SET attempts = attempts + 1,
		due = CASE WHEN attempts >= 5 THEN ?4 ELSE ?3 + (60000 << attempts) END`,
		id, task, time.Now().UnixMilli(), int64(math.MaxInt64))
	return err
}

// NextRetry is when the earliest backed-off task falls due, or zero.
func (s *Store) NextRetry(ctx context.Context) (time.Time, error) {
	var due sql.NullInt64
	err := s.ReadDB.QueryRowContext(ctx, "SELECT min(due) FROM gallery_retries WHERE due > ? AND due < ?",
		time.Now().UnixMilli(), int64(math.MaxInt64)).Scan(&due)
	if err != nil || !due.Valid {
		return time.Time{}, err
	}
	return time.UnixMilli(due.Int64), nil
}

// KeepVectors forgets vectors from any other model: they can't be compared with its own. While model
// has none, it also forgets the items another model failed on.
func (s *Store) KeepVectors(ctx context.Context, model string) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM media_vectors WHERE model <> ?", model); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM gallery_retries WHERE task = 'embed' AND NOT EXISTS (SELECT 1 FROM media_vectors)")
		return err
	})
}

// Vectors reads an account's vectors, with the items they belong to.
func (s *Store) Vectors(ctx context.Context, account int64) ([]int64, [][]float32, error) {
	rows, err := s.ReadDB.QueryContext(ctx, "SELECT media_id, vector FROM media_vectors WHERE account_id = ? ORDER BY media_id", account)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var ids []int64
	var vectors [][]float32
	for rows.Next() {
		var id int64
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, nil, err
		}
		ids = append(ids, id)
		vectors = append(vectors, DecodeVector(raw))
	}
	return ids, vectors, rows.Err()
}

// VectorsOf reads the vectors of those of an account's items that have one.
func (s *Store) VectorsOf(ctx context.Context, account int64, ids []int64) (map[int64][]float32, error) {
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.ReadDB.QueryContext(ctx, "SELECT media_id, vector FROM media_vectors WHERE account_id = ? AND media_id IN (SELECT value FROM json_each(?))",
		account, string(list))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]float32{}
	for rows.Next() {
		var id int64
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		out[id] = DecodeVector(raw)
	}
	return out, rows.Err()
}

// EncodeVector writes a vector as media_vectors stores it, in little-endian float32s.
func EncodeVector(vector []float32) []byte {
	out := make([]byte, 4*len(vector))
	for i, v := range vector {
		binary.LittleEndian.PutUint32(out[4*i:], math.Float32bits(v))
	}
	return out
}

// DecodeVector reads a vector EncodeVector wrote.
func DecodeVector(raw []byte) []float32 {
	out := make([]float32, len(raw)/4)
	for i := range out {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(raw[4*i:]))
	}
	return out
}

// Unit is a vector at unit length, as Studio keeps every embedding; one of zeros stays so.
func Unit(vector []float64) []float32 {
	var norm float64
	for _, v := range vector {
		norm = math.Hypot(norm, v)
	}
	out := make([]float32, len(vector))
	for i, v := range vector {
		if norm > 0 {
			out[i] = float32(v / norm)
		}
	}
	return out
}

// Dot is the cosine similarity of two unit vectors of one length.
func Dot(a, b []float32) float64 {
	var sum float64
	for i, v := range a {
		sum += float64(v) * float64(b[i])
	}
	return sum
}

// QueueIdle reports whether no job is running or waiting to run unheld, so background work leaves the GPU to people.
func (s *Store) QueueIdle(ctx context.Context) (bool, error) {
	var busy bool
	err := s.ReadDB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE status IN ('running', 'cancelling')
		OR (status = 'queued' AND NOT `+heldJob+`))`).Scan(&busy)
	return !busy, err
}

// Away reports whether nothing but Dream is running or queued, so nobody waits on Studio.
func (s *Store) Away(ctx context.Context) (bool, error) {
	var busy bool
	err := s.ReadDB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE origin != 'dream' AND (status IN ('running', 'cancelling')
		OR (status = 'queued' AND NOT `+heldJob+`)))`).Scan(&busy)
	return !busy, err
}

// DescriptionStatus is what the background description has left: items without a caption from the
// current version and items without a vector from the embedding model.
type DescriptionStatus struct {
	Captions int `json:"captions"`
	Vectors  int `json:"vectors"`
	// Failed counts items given up on until the next pass.
	Failed int `json:"failed"`
}

func (s *Store) DescriptionStatus(ctx context.Context, version string) (DescriptionStatus, error) {
	var out DescriptionStatus
	// Each count reads one partial index (media_captions, media_unembedded), never the wide media rows.
	err := s.ReadDB.QueryRowContext(ctx, `SELECT
		(SELECT count(*) FROM media INDEXED BY media_captions WHERE described <> ?2 AND kind <> 'audio' AND `+visibleMedia+`),
		(SELECT count(*) FROM media INDEXED BY media_unembedded WHERE embedded = 0 AND kind <> 'audio' AND `+visibleMedia+`),
		(SELECT count(*) FROM gallery_retries r JOIN media m ON m.id = r.media_id WHERE r.due = ?1 AND m.kind <> 'audio' AND m.hidden = 0 AND m.deleted_at IS NULL)`,
		int64(math.MaxInt64), version).
		Scan(&out.Captions, &out.Vectors, &out.Failed)
	return out, err
}

// RetryDescriptions starts a pass over what is left, retrying what failed.
func (s *Store) RetryDescriptions(ctx context.Context) error {
	_, err := s.WriteDB.ExecContext(ctx, "DELETE FROM gallery_retries")
	return err
}

// RatedEnough reports whether an account has at least n liked and n disliked items that have a
// vector, reading no further than those.
func (s *Store) RatedEnough(ctx context.Context, account int64, n int) (bool, error) {
	const of = `(SELECT count(*) FROM (SELECT 1 FROM media WHERE account_id = ?1 AND embedded = 1 AND hidden = 0
		AND (deleted_at IS NOT NULL) = 0 AND verdict %s LIMIT ?2)) = ?2`
	var enough bool
	err := s.ReadDB.QueryRowContext(ctx, "SELECT "+fmt.Sprintf(of, "= 'star'")+" AND "+fmt.Sprintf(of, "NOT IN ('star', 'neutral')"), account, n).Scan(&enough)
	return enough, err
}

// Rated lists an account's liked and disliked items that have a vector.
func (s *Store) Rated(ctx context.Context, account int64) (liked, disliked []int64, err error) {
	rows, err := s.ReadDB.QueryContext(ctx, `SELECT id, verdict = 'star' FROM media
		WHERE account_id = ? AND verdict <> 'neutral' AND embedded = 1 AND hidden = 0 AND (deleted_at IS NOT NULL) = 0`, account)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var like bool
		if err := rows.Scan(&id, &like); err != nil {
			return nil, nil, err
		}
		if like {
			liked = append(liked, id)
		} else {
			disliked = append(disliked, id)
		}
	}
	return liked, disliked, rows.Err()
}

// VisibleIDs is the set of an account's items that are not hidden.
func (s *Store) VisibleIDs(ctx context.Context, account int64) (map[int64]bool, error) {
	rows, err := s.ReadDB.QueryContext(ctx, "SELECT id FROM media WHERE account_id = ? AND "+visibleMedia, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}
