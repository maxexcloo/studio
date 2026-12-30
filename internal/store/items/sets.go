package items

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
)

type GallerySet struct {
	ID int64 `json:"id"`
	// Name is the set's title, else its earliest item's title or prompt.
	Name string `json:"name"`
	// Prompt is its earliest item's.
	Prompt string `json:"prompt,omitempty"`
	// Title is the set's own title, when it has one.
	Title string `json:"title,omitempty"`
	// Notes say what the set was for, as whoever made it wrote them.
	Notes string `json:"notes,omitempty"`
	// Run is the name its origin finds the set by, such as a chat turn's "conversation:turn".
	Run string `json:"run,omitempty"`
	// Members counts the set's items the gallery lists by default, of the filter's kind if it names one.
	Members  int   `json:"members"`
	HasVideo bool  `json:"hasVideo"`
	Latest   int64 `json:"latest"`
	// Cover is the newest visible item, the first the set's media list shows.
	Cover int64 `json:"cover,omitempty"`
	// Origin, OriginRef, OriginDetail and Model are the earliest item's, as on Media.
	Origin       string `json:"origin"`
	OriginRef    string `json:"originRef,omitempty"`
	OriginDetail string `json:"originDetail,omitempty"`
	Model        string `json:"model"`
	Pinned       bool   `json:"pinned,omitempty"`
}

// UpdateSet names, notes or pins one of the account's sets, leaving nil fields as they are; an empty title or notes clears it.
func (s *Store) UpdateSet(ctx context.Context, account, set int64, title, notes *string, pinned *bool) error {
	result, err := s.db.WriteDB.ExecContext(ctx, "UPDATE sets SET title = coalesce(?, title), notes = coalesce(?, notes), pinned = coalesce(?, pinned) WHERE account_id = ? AND id = ?",
		title, notes, pinned, account, set)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return cmp.Or(err, sql.ErrNoRows)
	}
	return nil
}

// NameRun titles the sets of an account's jobs still titled was, and notes those without notes, and
// returns them; a title or notes a person gave since stay.
func (s *Store) NameRun(ctx context.Context, account int64, jobs []int64, was, title, notes string) ([]GallerySet, error) {
	ids, err := json.Marshal(jobs)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.WriteDB.QueryContext(ctx, `UPDATE sets SET title = iif(title = ?1, ?2, title), notes = iif(notes = '', ?3, notes)
		WHERE account_id = ?4 AND id IN (SELECT set_id FROM jobs WHERE account_id = ?4 AND id IN (SELECT value FROM json_each(?5)))
		RETURNING id, title, notes`, was, title, notes, account, string(ids))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (GallerySet, error) {
		var set GallerySet
		err := rows.Scan(&set.ID, &set.Title, &set.Notes)
		return set, err
	})
}

// NewSet makes an empty set for work that owns it, such as a Dream card (staged) or a comparison.
func NewSet(ctx context.Context, tx *sql.Tx, account int64, origin string, staged bool) (int64, error) {
	var id int64
	err := tx.QueryRowContext(ctx, "INSERT INTO sets (account_id, origin, staged, created_at) VALUES (?, ?, ?, ?) RETURNING id",
		account, origin, staged, time.Now().UnixMilli()).Scan(&id)
	return id, err
}

// NamedSet finds or makes the account's set an origin names, such as a Reddit post.
func (s *Store) NamedSet(ctx context.Context, account int64, origin, ref string) (int64, error) {
	return NamedSet(ctx, s.db.WriteDB, account, origin, ref, time.Now().UnixMilli())
}

func NamedSet(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account int64, origin, ref string, now int64) (int64, error) {
	var id int64
	err := db.QueryRowContext(ctx, `INSERT INTO sets (account_id, origin, origin_ref, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (account_id, origin, origin_ref) WHERE origin_ref <> '' DO UPDATE SET origin_ref = excluded.origin_ref
		RETURNING id`, account, origin, ref, now).Scan(&id)
	return id, err
}
