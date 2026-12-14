package taste

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// A Note is something the person told Chat about their taste, which Dream's writer reads.
type Note struct {
	ID        int64  `json:"id"`
	Text      string `json:"text"`
	CreatedAt int64  `json:"createdAt"`
}

// An account keeps its latest maxNotes notes, each up to maxNote characters.
const (
	maxNotes = 50
	maxNote  = 500
)

// Notes lists an account's latest notes, newest first.
func Notes(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]Note, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id,text,created_at FROM taste_notes WHERE account_id=? ORDER BY id DESC LIMIT ?", account, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := []Note{}
	for rows.Next() {
		var n Note
		if err := rows.Scan(&n.ID, &n.Text, &n.CreatedAt); err != nil {
			return nil, err
		}
		notes = append(notes, n)
	}
	return notes, rows.Err()
}

func (s *service) addNote(ctx context.Context, account int64, text string) (Note, error) {
	n := Note{Text: strings.Join(strings.Fields(text), " "), CreatedAt: time.Now().UnixMilli()}
	if n.Text == "" || len([]rune(n.Text)) > maxNote {
		return n, plugin.ToolError{Message: "Write a note of 1 to 500 characters"}
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,?,?) RETURNING id",
			account, n.Text, n.CreatedAt).Scan(&n.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM taste_notes WHERE account_id=?1 AND id NOT IN
			(SELECT id FROM taste_notes WHERE account_id=?1 ORDER BY id DESC LIMIT ?2)`, account, maxNotes)
		return err
	})
	if err == nil {
		s.Publish(account, "changed", map[string]string{"action": "notes"})
	}
	return n, err
}

func (s *service) deleteNote(ctx context.Context, account, id int64) error {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return inserted(tx.ExecContext(ctx, "DELETE FROM taste_notes WHERE id=? AND account_id=?", id, account))
	})
	if err == nil {
		s.Publish(account, "changed", map[string]string{"action": "notes"})
	}
	return err
}

func (s *service) removeNote(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "note")
	if ok && respond(w, s.deleteNote(r.Context(), a.ID, id)) {
		w.WriteHeader(204)
	}
}

const noteSchema = `"note":{"type":"object","additionalProperties":false,"required":["action"],"description":"Instead of editing likes and dislikes: add a short note of what the user told you about their taste, which Dream draws on; list the notes; or delete one by ID. Add one only for a lasting preference, not a one-off request.","properties":{
"action":{"type":"string","enum":["add","list","delete"]},"text":{"type":"string","description":"For add: the note, in one sentence."},"id":{"type":"integer","description":"For delete: the note's ID."}}}`

type noteAction struct {
	Action string `json:"action"`
	Text   string `json:"text"`
	ID     int64  `json:"id"`
}

func (s *service) noteTool(ctx context.Context, a store.Account, n noteAction) (any, error) {
	switch n.Action {
	case "add":
		return s.addNote(ctx, a.ID, n.Text)
	case "delete":
		if err := s.deleteNote(ctx, a.ID, n.ID); err != nil {
			return nil, err
		}
		return map[string]int64{"deleted": n.ID}, nil
	case "list":
		var notes []Note
		err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
			notes, err = Notes(ctx, tx, a.ID, maxNotes)
			return err
		})
		return notes, err
	}
	return nil, plugin.ToolError{Message: "Choose add, list or delete"}
}
