package preferences

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// An account keeps its latest MaxNotes notes, each up to maxNote characters.
const (
	MaxNotes = 50
	maxNote  = 500
)

// Notes lists an account's latest notes, newest first.
func Notes(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]taste.Note, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id,text,created_at FROM taste_notes WHERE account_id=? ORDER BY id DESC LIMIT ?", account, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (taste.Note, error) {
		var n taste.Note
		err := rows.Scan(&n.ID, &n.Text, &n.CreatedAt)
		return n, err
	})
}

// noteText is text on one line, refused when empty or past maxNote characters.
func noteText(text string) (string, error) {
	text = strings.Join(strings.Fields(text), " ")
	if text == "" || len([]rune(text)) > maxNote {
		return text, plugin.ToolError{Message: "Write a note of 1 to 500 characters"}
	}
	return text, nil
}

type noteForm struct {
	Text string `json:"text"`
}

func (s *Service) AddNote(ctx context.Context, a accounts.Account, in noteForm) (taste.Note, error) {
	n := taste.Note{CreatedAt: time.Now().UnixMilli()}
	var err error
	if n.Text, err = noteText(in.Text); err != nil {
		return n, err
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,?,?) RETURNING id",
			a.ID, n.Text, n.CreatedAt).Scan(&n.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM taste_notes WHERE account_id=?1 AND id NOT IN
			(SELECT id FROM taste_notes WHERE account_id=?1 ORDER BY id DESC LIMIT ?2)`, a.ID, MaxNotes)
		return err
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "notes"})
	}
	return n, err
}

type noteNamed struct {
	ID int64 `json:"-" path:"id" label:"note"`
}

func (s *Service) RemoveNote(ctx context.Context, a accounts.Account, in noteNamed) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return inserted(tx.ExecContext(ctx, "DELETE FROM taste_notes WHERE id=? AND account_id=?", in.ID, a.ID))
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "notes"})
	}
	return plugin.None{}, plugin.Missing(err, NotFound)
}

type noteEdit struct {
	noteNamed
	noteForm
}

func (s *Service) EditNote(ctx context.Context, a accounts.Account, in noteEdit) (taste.Note, error) {
	n := taste.Note{ID: in.ID}
	var err error
	if n.Text, err = noteText(in.Text); err != nil {
		return n, err
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "UPDATE taste_notes SET text=? WHERE id=? AND account_id=? RETURNING created_at",
			n.Text, in.ID, a.ID).Scan(&n.CreatedAt)
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "notes"})
	}
	return n, plugin.Missing(err, NotFound)
}

// noteActions are what the note argument does.
var noteActions = []string{"add", "list", "edit", "delete"}

func NoteSchema(dream bool) string {
	dreamNote := ""
	if dream {
		dreamNote = ", which Dream draws on"
	}
	return `"note":{"type":"object","additionalProperties":false,"required":["action"],"description":"Instead of editing likes and dislikes: add a short note of what the user told you they want in generated pictures and video` + dreamNote + `; list the notes; or edit or delete one by ID. Add one only for a lasting preference, not a one-off request.","properties":{
"action":{"type":"string",` + plugin.Enum(noteActions...) + `},"text":{"type":"string","description":"For add and edit: the note, in one sentence."},"id":{"type":"integer","description":"For edit and delete: the note's ID."}}}`
}

type NoteAction struct {
	Action string `json:"action"`
	Text   string `json:"text"`
	ID     int64  `json:"id"`
}

func (s *Service) NoteTool(ctx context.Context, a accounts.Account, n NoteAction) (any, error) {
	switch n.Action {
	case "add":
		return s.AddNote(ctx, a, noteForm{n.Text})
	case "edit":
		return s.EditNote(ctx, a, noteEdit{noteNamed{n.ID}, noteForm{n.Text}})
	case "delete":
		if _, err := s.RemoveNote(ctx, a, noteNamed{n.ID}); err != nil {
			return nil, err
		}
		return map[string]int64{"deleted": n.ID}, nil
	case "list":
		var notes []taste.Note
		err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
			notes, err = Notes(ctx, tx, a.ID, MaxNotes)
			return err
		})
		return notes, err
	}
	return nil, plugin.Choose(noteActions)
}
