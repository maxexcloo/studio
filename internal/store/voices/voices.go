// Package voices holds the voices an account keeps to clone again, each a clip of its gallery and what the
// clip says.
package voices

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store/database"
)

// What a voice may hold.
const (
	MaxName       = 80
	MaxTranscript = 2000
)

var (
	ErrClip       = errors.New("choose your own audio as the voice")
	ErrForm       = errors.New("give the voice a name within 80 characters and what its clip says, word for word, within 2,000")
	ErrName       = errors.New("another voice has this name")
	ErrTranscript = errors.New("write what the clip says, word for word, as Studio didn't make it from words it knows")
)

// Voice is a voice kept to clone again.
type Voice struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// Media is the gallery's clip of the voice, and Transcript what it says, word for word.
	Media      int64  `json:"media"`
	Transcript string `json:"transcript"`
}

// Store is what the database holds of voices.
type Store struct{ db *database.DB }

// New is the voices of db.
func New(db *database.DB) *Store { return &Store{db} }

// A voice whose clip is in the trash is gone until the clip is back.
const selectVoices = `SELECT v.id,v.name,v.media,v.transcript FROM voices v JOIN media m ON m.id=v.media AND m.deleted_at IS NULL WHERE v.account_id=?`

func scan(row interface{ Scan(...any) error }) (v Voice, err error) {
	return v, row.Scan(&v.ID, &v.Name, &v.Media, &v.Transcript)
}

// All are the account's voices by name.
func (s *Store) All(ctx context.Context, account int64) ([]Voice, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, selectVoices+" ORDER BY v.name,v.id", account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Voice, error) { return scan(rows) })
}

// Named finds one of the account's voices by its name, in any case.
func (s *Store) Named(ctx context.Context, account int64, name string) (Voice, error) {
	return scan(s.db.ReadDB.QueryRowContext(ctx, selectVoices+" AND v.name=?", account, strings.TrimSpace(name)))
}

// Save adds the voice, or changes the account's one of its ID. One without a transcript says the words
// Studio made its clip from.
func (s *Store) Save(ctx context.Context, account int64, v Voice) (saved Voice, err error) {
	v.Name, v.Transcript = strings.TrimSpace(v.Name), strings.TrimSpace(v.Transcript)
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		if v.ID != 0 {
			if err := tx.QueryRowContext(ctx, "SELECT id FROM voices WHERE account_id=? AND id=?", account, v.ID).Scan(&v.ID); err != nil {
				return err
			}
		}
		var words string
		err := tx.QueryRowContext(ctx, "SELECT prompt FROM media WHERE account_id=? AND id=? AND kind='audio' AND deleted_at IS NULL", account, v.Media).Scan(&words)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrClip
		}
		if err != nil {
			return err
		}
		if v.Transcript == "" {
			if v.Transcript = strings.TrimSpace(words); v.Transcript == "" {
				return ErrTranscript
			}
		}
		if v.Name == "" || utf8.RuneCountInString(v.Name) > MaxName || utf8.RuneCountInString(v.Transcript) > MaxTranscript {
			return ErrForm
		}
		// One whose clip is in the trash gives its name up.
		if _, err := tx.ExecContext(ctx, `DELETE FROM voices WHERE account_id=? AND name=? AND id<>?
			AND media IN (SELECT id FROM media WHERE deleted_at IS NOT NULL)`, account, v.Name, v.ID); err != nil {
			return err
		}
		var taken bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM voices WHERE account_id=? AND name=? AND id<>?)", account, v.Name, v.ID).Scan(&taken); err != nil {
			return err
		}
		if taken {
			return ErrName
		}
		if v.ID == 0 {
			err = tx.QueryRowContext(ctx, "INSERT INTO voices(account_id,name,media,transcript) VALUES (?,?,?,?) RETURNING id", account, v.Name, v.Media, v.Transcript).Scan(&v.ID)
		} else {
			err = tx.QueryRowContext(ctx, "UPDATE voices SET name=?,media=?,transcript=? WHERE account_id=? AND id=? RETURNING id", v.Name, v.Media, v.Transcript, account, v.ID).Scan(&v.ID)
		}
		saved = v
		return err
	})
	return saved, err
}

// Delete forgets one of the account's voices; its clip stays.
func (s *Store) Delete(ctx context.Context, account, id int64) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "DELETE FROM voices WHERE account_id=? AND id=? RETURNING id", account, id).Scan(&id)
	})
}
