package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// errStale is a suggestion whose entries have changed since it was made.
var errStale error = plugin.ConflictError("That suggestion no longer applies")

// aliasRead is how many requested phrases one look compares by meaning.
const aliasRead = 300

// tidyNext looks for tidy-ups for one account due a look, reporting whether it looked and when the
// next is due. An account is due tidyGap after its last look once it has a taste of its own or
// learnt patterns.
func (s *service) tidyNext(ctx context.Context) (bool, time.Time, error) {
	var account int64
	var due *int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT a.id,coalesce(r.ran_at,0)+? FROM accounts a LEFT JOIN taste_tidy_runs r ON r.account_id=a.id
			WHERE a.id IN (SELECT account_id FROM taste_profiles UNION SELECT account_id FROM taste_asks)
			ORDER BY coalesce(r.ran_at,0) LIMIT 1`, tidyGap.Milliseconds()).Scan(&account, &due)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil || due == nil {
		return false, time.Time{}, err
	}
	if at := time.UnixMilli(*due); at.After(time.Now()) {
		return false, at, nil
	}
	err = s.tidy(ctx, account)
	if err != nil && ctx.Err() == nil {
		slog.Warn("Taste tidy-ups", "account", account, "error", err)
	}
	// A failed look waits for the next turn too, rather than retrying at once.
	return true, time.Time{}, errors.Join(ctx.Err(), s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_tidy_runs VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET ran_at=excluded.ran_at`,
			account, time.Now().UnixMilli())
		return err
	}))
}

// tidy looks for an account's tidy-ups and keeps those that are new, up to tidyWaiting waiting.
func (s *service) tidy(ctx context.Context, account int64) error {
	t := &tidying{now: time.Now(), seen: map[string]int64{}}
	var phrases []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if t.p, err = readPreferences(ctx, tx, account); err != nil {
			return err
		}
		if phrases, err = askPhrases(ctx, tx, account, aliasRead); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, r := range slices.Concat(t.p.Likes.Refs, t.p.Dislikes.Refs) {
		if r.Kind == "words" || r.Kind == "tags" {
			phrases = append(phrases, r.ID)
		}
	}
	// Without embeddings, phrases are compared by their words alone.
	if t.vectors, _, err = s.phraseVectors(ctx, account, phrases); err != nil {
		return err
	}
	if err := s.aliasAsks(ctx, account, t.p, t.vectors); err != nil {
		return err
	}
	if s.Radiance != nil {
		if t.facts, err = ReadFacts(ctx, s.Services); err != nil {
			return err
		}
	}
	if t.loras, err = library.LoadLoRAs(ctx, s.Store); err != nil {
		return err
	}
	t.names = map[string]map[string]string{"models": s.Store.Models.LibraryNames(ctx, "model"), "loras": s.Store.Models.LibraryNames(ctx, "lora")}
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if _, t.asks, err = effective(ctx, tx, account); err != nil {
			return err
		}
		if t.judged, err = readResults(ctx, tx, account, "m.verdict IN ('star','hide') AND "+verdictTeaches, judgedRead); err != nil {
			return err
		}
		if t.made, err = readResults(ctx, tx, account, "m.kind IN ('image','video')", madeRead); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT key,seen_at FROM taste_seen WHERE account_id=?", account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			var at int64
			if err := rows.Scan(&key, &at); err != nil {
				return err
			}
			t.seen[key] = at
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	t.entries = entries(t.p, t.asks)
	found := t.candidates()
	var waiting int
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM taste_suggestions WHERE account_id=? AND status='pending'", account).Scan(&waiting)
	}); err != nil {
		return err
	}
	// The text model is asked only while there is room for what it finds.
	if waiting+len(found) < tidyWaiting && (s.write != nil || s.Assistant != nil && s.Radiance != nil) {
		a, err := s.Store.Accounts.EnabledAccount(ctx, account)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		for _, side := range []string{"likes", "dislikes"} {
			if err != nil {
				break
			}
			wider, ok, askErr := s.generalising(ctx, a, t, side)
			if askErr != nil {
				slog.Warn("Taste tidy-ups: generalising", "account", account, "error", askErr)
				break
			}
			if ok {
				found = append(found, wider)
			}
		}
	}
	for i := range found {
		found[i].Preview = preview(found[i].Change, t.made)
	}
	changed := false
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, asks, err := effective(ctx, tx, account)
		if err != nil {
			return err
		}
		// Waiting ones whose entries changed since go.
		pending, err := readSuggestions(ctx, tx, account, "status='pending'")
		if err != nil {
			return err
		}
		for _, old := range pending {
			if !applies(p, asks, old.Change) {
				if _, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE id=?", old.ID); err != nil {
					return err
				}
				changed = true
			}
		}
		for _, sg := range found {
			var count, refused int
			if err := tx.QueryRowContext(ctx, `SELECT count(CASE WHEN status='pending' THEN 1 END),
				coalesce((SELECT max(evidence) FROM taste_suggestions WHERE account_id=?1 AND key=?2 AND status='refused'),0)
				FROM taste_suggestions WHERE account_id=?1`, account, sg.key).Scan(&count, &refused); err != nil {
				return err
			}
			if count >= tidyWaiting {
				break
			}
			var taken bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM taste_suggestions WHERE account_id=? AND key=? AND status<>'refused')",
				account, sg.key).Scan(&taken); err != nil {
				return err
			}
			// A refused one comes back only once its evidence doubles.
			if taken || refused > 0 && sg.evidence < 2*refused || !applies(p, asks, sg.Change) {
				continue
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE account_id=? AND key=? AND status='refused'", account, sg.key); err != nil {
				return err
			}
			raw, err := json.Marshal(sg.Change)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO taste_suggestions(account_id,kind,key,title,why,change,evidence,preview,created_at)
				VALUES (?,?,?,?,?,?,?,?,?)`, account, sg.Kind, sg.key, sg.Title, sg.Why, string(raw), sg.evidence, sg.Preview, time.Now().UnixMilli()); err != nil {
				return err
			}
			changed = true
		}
		// Each entry's first sighting, for what has matched nothing since.
		keys := []string{}
		for _, e := range t.entries {
			keys = append(keys, e.key())
		}
		list, _ := json.Marshal(keys)
		if _, err := tx.ExecContext(ctx, "DELETE FROM taste_seen WHERE account_id=? AND key NOT IN (SELECT value FROM json_each(?))", account, string(list)); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO taste_seen SELECT ?,value,? FROM json_each(?) WHERE true ON CONFLICT DO NOTHING", account, t.now.UnixMilli(), string(list))
		return err
	})
	if err == nil && changed {
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "suggestions"})
	}
	return err
}

func readSuggestions(ctx context.Context, tx *sql.Tx, account int64, where string, args ...any) ([]Suggestion, error) {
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
func applies(p Preferences, asks []Ask, c Change) bool {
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
		if !slices.ContainsFunc(asks, func(a Ask) bool { return a.Kind == f.Kind && a.key == f.Key }) {
			return false
		}
	}
	return true
}

// change applies a change to an account's entries, or takes it back (undo): references removed
// and added, and learnt patterns forgotten or learnt again.
func change(ctx context.Context, tx *sql.Tx, account int64, c Change, undo bool) error {
	p, err := readPreferences(ctx, tx, account)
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
	e := preferenceEdit{}
	if len(c.Likes.Remove)+len(c.Likes.Add) > 0 {
		e.Likes = &likes
	}
	if len(c.Dislikes.Remove)+len(c.Dislikes.Add) > 0 {
		e.Dislikes = &dislikes
	}
	if e.Likes != nil || e.Dislikes != nil {
		valid, err := editPreferences(ctx, tx, account, e)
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

// decideSuggestion accepts or refuses a waiting suggestion; accepting one whose entries changed
// since removes it instead.
func (s *service) decideSuggestion(ctx context.Context, a accounts.Account, in suggestionForm) (Suggestion, error) {
	if in.Action != "accept" && in.Action != "refuse" {
		return Suggestion{}, plugin.ToolError{Message: "Accept or refuse a suggestion"}
	}
	var out Suggestion
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		found, err := readSuggestions(ctx, tx, a.ID, "id=? AND status='pending'", in.ID)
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
			p, asks, err := effective(ctx, tx, a.ID)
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
		return Suggestion{}, plugin.Missing(err, notFound)
	}
	plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "suggestions"})
	return out, nil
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

func (s *service) dropSuggestion(ctx context.Context, account, id int64) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE id=? AND account_id=?", id, account)
		return err
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "suggestions"})
	}
}

// undoSuggestion takes back an accepted or refused suggestion, which waits again.
func (s *service) undoSuggestion(ctx context.Context, a accounts.Account, in suggestionNamed) (Suggestion, error) {
	var out Suggestion
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		found, err := readSuggestions(ctx, tx, a.ID, "id=? AND status<>'pending'", in.ID)
		if err != nil {
			return err
		}
		if len(found) == 0 {
			return sql.ErrNoRows
		}
		out = found[0]
		if out.Status == "accepted" {
			if err := change(ctx, tx, a.ID, out.Change, true); err != nil {
				return err
			}
		}
		out.Status = "pending"
		_, err = tx.ExecContext(ctx, "UPDATE taste_suggestions SET status='pending',decided_at=NULL WHERE id=?", in.ID)
		return err
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "suggestions"})
	}
	return out, plugin.Missing(err, notFound)
}

func (s *service) tidyTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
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
		return s.undoSuggestion(ctx, a, suggestion)
	}
	return s.decideSuggestion(ctx, a, suggestionForm{suggestion, decision{args.Action, args.Phrase}})
}
