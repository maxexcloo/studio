package store

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"math"
	"time"
)

// Background description reads visible media newest first: captions, titles and tags with a
// vision model, and image vectors with an embedding model. A failed item waits in gallery_retries.

const visibleMedia = "hidden = 0 AND deleted_at IS NULL"

func notRetrying(task string) string {
	return " AND NOT EXISTS (SELECT 1 FROM gallery_retries r WHERE r.media_id = media.id AND r.task = '" + task + "' AND r.due > ?)"
}

// Undescribed is the newest visible item without a caption, or sql.ErrNoRows.
func (s *Store) Undescribed(ctx context.Context) (Media, error) {
	return scanMedia(s.read.QueryRowContext(ctx, "SELECT "+mediaColumns+" FROM media WHERE described = '' AND "+visibleMedia+
		notRetrying("describe")+" ORDER BY id DESC LIMIT 1", time.Now().UnixMilli()))
}

// Unembedded lists the newest visible or staged items without a vector: staged results awaiting a
// verdict are compared by their vectors before they are shown.
func (s *Store) Unembedded(ctx context.Context, limit int) ([]Media, error) {
	return s.galleryRows(ctx, "SELECT "+mediaColumns+" FROM media WHERE (hidden = 0 OR set_id <> '') AND deleted_at IS NULL"+
		" AND NOT EXISTS (SELECT 1 FROM media_vectors v WHERE v.media_id = media.id)"+notRetrying("embed")+
		" ORDER BY id DESC LIMIT ?", time.Now().UnixMilli(), limit)
}

type Description struct {
	Title   string
	Caption string
	Tags    []string
}

// Describe saves what an item shows under the instructions' version, and titles it unless a person did.
func (s *Store) Describe(ctx context.Context, id int64, version string, d Description) (Media, error) {
	tags, err := json.Marshal(d.Tags)
	if err != nil {
		return Media{}, err
	}
	var m Media
	err = s.Write(ctx, func(tx *sql.Tx) error {
		m, err = scanMedia(tx.QueryRowContext(ctx, `UPDATE media SET caption = ?1, tags = ?2, described = ?3,
			title = CASE WHEN title = '' OR title_auto THEN ?4 ELSE title END,
			title_auto = CASE WHEN title = '' OR title_auto THEN ?4 <> '' ELSE 0 END WHERE id = ?5 RETURNING `+mediaColumns,
			d.Caption, string(tags), version, d.Title, id))
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM gallery_retries WHERE media_id = ? AND task = 'describe'", id)
		return err
	})
	return m, err
}

// Outline gives an item the vision pass has not described yet a title, caption and tags written
// from its prompt, keeping any it has; the vision pass still describes it. It returns
// sql.ErrNoRows when there was nothing to fill.
func (s *Store) Outline(ctx context.Context, id int64, d Description) (Media, error) {
	tags, err := json.Marshal(d.Tags)
	if err != nil {
		return Media{}, err
	}
	return scanMedia(s.write.QueryRowContext(ctx, `UPDATE media SET caption = iif(caption = '', ?1, caption),
		tags = iif(caption = '', ?2, tags), title_auto = iif(title = '', ?3 <> '', title_auto), title = iif(title = '', ?3, title)
		WHERE id = ?4 AND described = '' AND (caption = '' OR title = '') RETURNING `+mediaColumns,
		d.Caption, string(tags), d.Title, id))
}

// SaveVector keeps a unit-length vector for an item.
func (s *Store) SaveVector(ctx context.Context, item Media, model string, vector []float32) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO media_vectors VALUES (?, ?, ?, ?)",
			item.ID, item.AccountID, model, encodeVector(vector)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM gallery_retries WHERE media_id = ? AND task = 'embed'", item.ID)
		return err
	})
}

// RetryLater backs off an item's task: a minute doubling with each attempt, given up after six.
func (s *Store) RetryLater(ctx context.Context, id int64, task string) error {
	_, err := s.write.ExecContext(ctx, `INSERT INTO gallery_retries VALUES (?1, ?2, 1, ?3 + 60000)
		ON CONFLICT(media_id, task) DO UPDATE SET attempts = attempts + 1,
		due = CASE WHEN attempts >= 5 THEN ?4 ELSE ?3 + (60000 << attempts) END`,
		id, task, time.Now().UnixMilli(), int64(math.MaxInt64))
	return err
}

// NextRetry is when the earliest backed-off task falls due, or zero.
func (s *Store) NextRetry(ctx context.Context) (time.Time, error) {
	var due sql.NullInt64
	err := s.read.QueryRowContext(ctx, "SELECT min(due) FROM gallery_retries WHERE due > ? AND due < ?",
		time.Now().UnixMilli(), int64(math.MaxInt64)).Scan(&due)
	if err != nil || !due.Valid {
		return time.Time{}, err
	}
	return time.UnixMilli(due.Int64), nil
}

// KeepVectors forgets vectors from any other model: they can't be compared with its own.
func (s *Store) KeepVectors(ctx context.Context, model string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM media_vectors WHERE model <> ?", model)
	return err
}

// Vectors reads an account's vectors, with the items they belong to.
func (s *Store) Vectors(ctx context.Context, account int64) ([]int64, [][]float32, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT media_id, vector FROM media_vectors WHERE account_id = ? ORDER BY media_id", account)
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
	rows, err := s.read.QueryContext(ctx, "SELECT media_id, vector FROM media_vectors WHERE account_id = ? AND media_id IN (SELECT value FROM json_each(?))",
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

func encodeVector(vector []float32) []byte {
	out := make([]byte, 4*len(vector))
	for i, v := range vector {
		binary.LittleEndian.PutUint32(out[4*i:], math.Float32bits(v))
	}
	return out
}

// DecodeVector reads a vector as media_vectors stores it.
func DecodeVector(raw []byte) []float32 {
	out := make([]float32, len(raw)/4)
	for i := range out {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(raw[4*i:]))
	}
	return out
}

// DescriptionCounts is what a pass over each scope would take now.
type DescriptionCounts struct {
	Missing  int `json:"missing"`
	Outdated int `json:"outdated"`
	All      int `json:"all"`
}

// QueueIdle reports whether no job is running or waiting to run, so background work leaves the GPU to people.
func (s *Store) QueueIdle(ctx context.Context) (bool, error) {
	var busy bool
	err := s.read.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE status IN ('running', 'cancelling')
		OR (status = 'queued' AND account_id NOT IN (SELECT account_id FROM queue_controls WHERE paused)))`).Scan(&busy)
	return !busy, err
}

type DescriptionStatus struct {
	Captions DescriptionCounts `json:"captions"`
	Vectors  DescriptionCounts `json:"vectors"`
	// Failed counts items given up on until the next pass.
	Failed int `json:"failed"`
}

func (s *Store) DescriptionStatus(ctx context.Context, version, model string) (DescriptionStatus, error) {
	var out DescriptionStatus
	err := s.read.QueryRowContext(ctx, `SELECT count(*), coalesce(sum(described = ''), 0), coalesce(sum(described NOT IN ('', ?1)), 0),
		coalesce(sum(v.media_id IS NULL), 0), coalesce(sum(v.model <> ?2), 0),
		(SELECT count(*) FROM gallery_retries WHERE due = ?3)
		FROM media LEFT JOIN media_vectors v ON v.media_id = media.id WHERE `+visibleMedia, version, model, int64(math.MaxInt64)).
		Scan(&out.Captions.All, &out.Captions.Missing, &out.Captions.Outdated, &out.Vectors.Missing, &out.Vectors.Outdated, &out.Failed)
	out.Vectors.All = out.Captions.All
	return out, err
}

// RedoDescriptions starts a pass: missing retries what failed, outdated also redoes captions
// written under older instructions, and all redoes every caption and vector.
func (s *Store) RedoDescriptions(ctx context.Context, scope, version, model string) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		type statement struct {
			query string
			args  []any
		}
		statements := []statement{{"DELETE FROM gallery_retries", nil}}
		switch scope {
		case "outdated":
			statements = append(statements, statement{"UPDATE media SET described = '' WHERE described NOT IN ('', ?)", []any{version}},
				statement{"DELETE FROM media_vectors WHERE model <> ?", []any{model}})
		case "all":
			statements = append(statements, statement{"UPDATE media SET described = '' WHERE described <> ''", nil},
				statement{"DELETE FROM media_vectors", nil})
		}
		for _, st := range statements {
			if _, err := tx.ExecContext(ctx, st.query, st.args...); err != nil {
				return err
			}
		}
		return nil
	})
}

// VisibleIDs is the set of an account's items neither hidden nor in the trash.
func (s *Store) VisibleIDs(ctx context.Context, account int64) (map[int64]bool, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT id FROM media WHERE account_id = ? AND "+visibleMedia, account)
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
