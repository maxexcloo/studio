package tidy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// errStale is a suggestion whose entries have changed since it was made.
var errStale error = plugin.ConflictError("That suggestion no longer applies")

func ReadSuggestions(ctx context.Context, tx *sql.Tx, account int64, where string, args ...any) ([]Suggestion, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,kind,key,title,why,change,evidence,preview,status,created_at FROM taste_suggestions
		WHERE account_id=? AND `+where+` ORDER BY id`, append([]any{account}, args...)...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (sg Suggestion, err error) {
		var raw string
		if err := rows.Scan(&sg.ID, &sg.Kind, &sg.key, &sg.Title, &sg.Why, &raw, &sg.evidence, &sg.Preview, &sg.Status, &sg.CreatedAt); err != nil {
			return sg, err
		}
		return sg, json.Unmarshal([]byte(raw), &sg.Change)
	})
}

// applies reports whether a change still fits the entries: each reference it removes is there as
// it was, and each pattern it forgets is still learnt.
func applies(p preferences.Preferences, asks []preferences.Ask, c Change) bool {
	there := func(refs []taste.Ref, r taste.Ref) bool {
		return slices.ContainsFunc(refs, func(o taste.Ref) bool { return o.Same(r) && o.Always == r.Always && o.Never == r.Never })
	}
	for _, r := range c.Likes.Remove {
		if !there(p.Likes.Refs, r) {
			return false
		}
	}
	for _, r := range c.Dislikes.Remove {
		if !there(p.Dislikes.Refs, r) {
			return false
		}
	}
	for _, f := range c.Forget {
		if !slices.ContainsFunc(asks, func(a preferences.Ask) bool { return a.Kind == f.Kind && a.Key == f.Key }) {
			return false
		}
	}
	return true
}

// change applies a change to an account's entries, or takes it back (undo): references removed
// and added, and learnt patterns forgotten or learnt again.
func change(ctx context.Context, tx *sql.Tx, account int64, c Change, undo bool) error {
	p, err := preferences.Read(ctx, tx, account)
	if err != nil {
		return err
	}
	edit := func(side taste.Side, sc SideChange) taste.Side {
		remove, add := sc.Remove, sc.Add
		if undo {
			remove, add = add, remove
		}
		side.Refs = slices.DeleteFunc(slices.Clone(side.Refs), func(r taste.Ref) bool { return slices.ContainsFunc(remove, r.Same) })
		for _, r := range add {
			side.Refs = append(slices.DeleteFunc(side.Refs, r.Same), r)
		}
		return side
	}
	likes, dislikes := edit(p.Likes, c.Likes), edit(p.Dislikes, c.Dislikes)
	// Only the sides it changes are written, so a reference on the other stays.
	e := preferences.PreferenceEdit{}
	if len(c.Likes.Remove)+len(c.Likes.Add) > 0 {
		e.Likes = &likes
	}
	if len(c.Dislikes.Remove)+len(c.Dislikes.Add) > 0 {
		e.Dislikes = &dislikes
	}
	if e.Likes != nil || e.Dislikes != nil {
		valid, err := preferences.Edit(ctx, tx, account, e)
		if err != nil {
			return err
		}
		if !valid {
			return errStale
		}
	}
	for _, f := range c.Forget {
		statement := "INSERT INTO taste_dismissed VALUES (?,?,?) ON CONFLICT DO NOTHING"
		if undo {
			statement = "DELETE FROM taste_dismissed WHERE account_id=? AND kind=? AND key=?"
		}
		if _, err := tx.ExecContext(ctx, statement, account, f.Kind, f.Key); err != nil {
			return err
		}
	}
	return nil
}

type decision struct {
	Action string `json:"action"`
	// Phrase replaces the word or tag an accepted suggestion adds, edited first.
	Phrase string `json:"phrase,omitempty"`
}

type suggestionNamed struct {
	ID int64 `json:"-" path:"id" label:"suggestion"`
}

type suggestionForm struct {
	suggestionNamed
	decision
}

// DecideSuggestion accepts or refuses a waiting suggestion; accepting one whose entries changed
// since removes it instead.
func (s *Service) DecideSuggestion(ctx context.Context, a accounts.Account, in suggestionForm) (Suggestion, error) {
	if in.Action != "accept" && in.Action != "refuse" {
		return Suggestion{}, plugin.ToolError{Message: "Accept or refuse a suggestion"}
	}
	var out Suggestion
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		found, err := ReadSuggestions(ctx, tx, a.ID, "id=? AND status='pending'", in.ID)
		if err != nil {
			return err
		}
		if len(found) == 0 {
			return sql.ErrNoRows
		}
		out = found[0]
		status := "refused"
		if in.Action == "accept" {
			status = "accepted"
			p, asks, err := preferences.Effective(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			if !applies(p, asks, out.Change) {
				return errStale
			}
			if phrase := strings.Join(strings.Fields(in.Phrase), " "); phrase != "" {
				if !edited(&out.Change, phrase) {
					return plugin.ToolError{Message: "That suggestion adds no word to edit"}
				}
			}
			if err := change(ctx, tx, a.ID, out.Change, false); err != nil {
				return err
			}
		}
		raw, err := json.Marshal(out.Change)
		if err != nil {
			return err
		}
		out.Status = status
		_, err = tx.ExecContext(ctx, "UPDATE taste_suggestions SET status=?,change=?,decided_at=? WHERE id=?", status, string(raw), time.Now().UnixMilli(), in.ID)
		return err
	})
	if errors.Is(err, errStale) {
		s.dropSuggestion(ctx, a.ID, in.ID)
	}
	if err != nil {
		return Suggestion{}, plugin.Missing(err, preferences.NotFound)
	}
	plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: changed(out.Status)})
	return out, nil
}

// changed is what deciding a suggestion, or taking that back, changes in Taste: its preferences where it was
// accepted.
func changed(status string) string {
	if status == "accepted" {
		return "preferences"
	}
	return "suggestions"
}

// edited replaces the word or tag a change adds with phrase, reporting whether it adds one.
func edited(c *Change, phrase string) bool {
	for _, sc := range []*SideChange{&c.Likes, &c.Dislikes} {
		for i, r := range sc.Add {
			if r.Kind == "words" || r.Kind == "tags" {
				sc.Add[i].ID = phrase
				return true
			}
		}
	}
	return false
}

func (s *Service) dropSuggestion(ctx context.Context, account, id int64) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE id=? AND account_id=?", id, account)
		return err
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "suggestions"})
	}
}

// UndoSuggestion takes back an accepted or refused suggestion, which waits again.
func (s *Service) UndoSuggestion(ctx context.Context, a accounts.Account, in suggestionNamed) (Suggestion, error) {
	var out Suggestion
	var was string
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		found, err := ReadSuggestions(ctx, tx, a.ID, "id=? AND status<>'pending'", in.ID)
		if err != nil {
			return err
		}
		if len(found) == 0 {
			return sql.ErrNoRows
		}
		out = found[0]
		was = out.Status
		if was == "accepted" {
			if err := change(ctx, tx, a.ID, out.Change, true); err != nil {
				return err
			}
		}
		out.Status = "pending"
		_, err = tx.ExecContext(ctx, "UPDATE taste_suggestions SET status='pending',decided_at=NULL WHERE id=?", in.ID)
		return err
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: changed(was)})
	}
	return out, plugin.Missing(err, preferences.NotFound)
}

func (s *Service) Tool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Suggestion int64  `json:"suggestion"`
		Action     string `json:"action"`
		Phrase     string `json:"phrase"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	suggestion := suggestionNamed{args.Suggestion}
	if args.Action == "undo" {
		return s.UndoSuggestion(ctx, a, suggestion)
	}
	return s.DecideSuggestion(ctx, a, suggestionForm{suggestion, decision{args.Action, args.Phrase}})
}
