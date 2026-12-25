package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// maxEntries caps an idea list an account writes, and maxEntry each entry's characters.
const (
	maxEntries = 200
	maxEntry   = 200
)

type shippedList struct {
	id, name, title string
	options         []option[string]
}

// shippedLists are the lists a new image idea draws its look from, A–Z by title, each named for the
// part of the look it fills. A gaze that meets the camera starts with twice the share, as it is
// liked most.
var shippedLists = []shippedList{
	{"action", "Action", "Actions", shared(prompts.Actions)},
	{"framing", "Composition", "Compositions", shared(prompts.Compositions)},
	{"expression", "Expression", "Expressions", shared(prompts.Expressions)},
	{"gaze", "Gaze", "Gazes", shared(prompts.Gazes, "looking straight into the camera", "glancing back at the camera over a shoulder", "meeting the camera's eye mid-action")},
	{"lighting", "Light", "Lighting", shared(prompts.Lighting)},
	{"mood", "Mood", "Moods", shared(prompts.Moods)},
	{"palette", "Palette", "Palettes", shared(prompts.Palettes)},
	{"setting", "Place", "Places", shared(prompts.Settings)},
	{"medium", "Style", "Styles", shared(prompts.Media, "a photograph")},
	{"subject", "Subject", "Subjects", shared(prompts.Subjects)},
	{"twist", "Twist", "Twists", []option[string]{
		{"an impossible change of scale", 1},
		{"an object made of an unexpected material", 1},
		{"two different worlds meeting in one place", 1},
		{"an everyday moment from an unusual viewpoint", 1},
		{"nature behaving impossibly", 1},
		{"an animal or creature doing a human job", 1},
		{"a familiar place in another era", 1},
	}},
}

// ideaList is one list as the account has it. Name is one of its entries and Title all of them.
type ideaList struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Title   string   `json:"title"`
	Entries []string `json:"entries"`
	// Changed is whether the account's list differs from the shipped one.
	Changed bool `json:"changed"`
}

func readLists(ctx context.Context, tx *sql.Tx, account int64) ([]ideaList, error) {
	own := map[string][]string{}
	rows, err := tx.QueryContext(ctx, "SELECT list,entries FROM dream_idea_lists WHERE account_id=?", account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		entries := []string{}
		if err := json.Unmarshal(raw, &entries); err != nil {
			return nil, err
		}
		own[id] = entries
	}
	out := make([]ideaList, len(shippedLists))
	for i, l := range shippedLists {
		entries, changed := own[l.id]
		if !changed {
			entries = values(l.options)
		}
		out[i] = ideaList{l.id, l.name, l.title, entries, changed}
	}
	return out, rows.Err()
}

func values(options []option[string]) []string {
	out := make([]string, len(options))
	for i, o := range options {
		out[i] = o.value
	}
	return out
}

// ideaOptions are the account's lists as options to draw from, by ID; a shipped entry keeps its share.
func ideaOptions(ctx context.Context, tx *sql.Tx, account int64) (map[string][]option[string], error) {
	lists, err := readLists(ctx, tx, account)
	out := map[string][]option[string]{}
	for i, l := range lists {
		for _, entry := range l.Entries {
			o := option[string]{entry, 1}
			if j := slices.IndexFunc(shippedLists[i].options, func(s option[string]) bool { return s.value == entry }); j >= 0 {
				o = shippedLists[i].options[j]
			}
			out[l.ID] = append(out[l.ID], o)
		}
	}
	return out, err
}

func (s *service) ideaLists(w http.ResponseWriter, r *http.Request, a store.Account) {
	var lists []ideaList
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) (err error) {
		lists, err = readLists(r.Context(), tx, a.ID)
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"lists": lists})
	}
}

// listEdit replaces a list's entries, or adds and removes some; its entries may end up empty, and
// then Dream draws nothing for that part.
type listEdit struct {
	Entries *[]string `json:"entries,omitempty"`
	Add     []string  `json:"add,omitempty"`
	Remove  []string  `json:"remove,omitempty"`
}

func (e listEdit) apply(entries []string) ([]string, error) {
	if e.Entries != nil {
		entries = *e.Entries
	}
	out := []string{}
	for _, entry := range slices.Concat(entries, e.Add) {
		entry = strings.Join(strings.Fields(entry), " ")
		same := func(other string) bool { return strings.EqualFold(strings.Join(strings.Fields(other), " "), entry) }
		if entry == "" || slices.ContainsFunc(out, same) || slices.ContainsFunc(e.Remove, same) {
			continue
		}
		if len([]rune(entry)) > maxEntry {
			return nil, invalid("Keep each entry to " + strconv.Itoa(maxEntry) + " characters")
		}
		if safety.Refused(entry) {
			return nil, safety.ErrRefused
		}
		out = append(out, entry)
	}
	if len(out) > maxEntries {
		return nil, invalid("Keep each list to " + strconv.Itoa(maxEntries) + " entries")
	}
	return out, nil
}

func (s *service) editList(w http.ResponseWriter, r *http.Request, a store.Account) {
	var edit listEdit
	if plugin.Decode(w, r, &edit) {
		s.saveList(w, r, a, edit.apply)
	}
}

// resetList puts a shipped list back.
func (s *service) resetList(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.saveList(w, r, a, nil)
}

// saveList keeps what edit makes of one of the account's lists, or the shipped list without one.
func (s *service) saveList(w http.ResponseWriter, r *http.Request, a store.Account, edit func([]string) ([]string, error)) {
	ctx := r.Context()
	i := slices.IndexFunc(shippedLists, func(l shippedList) bool { return l.id == r.PathValue("list") })
	if i < 0 {
		plugin.Problem(w, http.StatusNotFound, "Choose one of Dream's idea lists")
		return
	}
	var list ideaList
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		lists, err := readLists(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		list = lists[i]
		shipped := values(shippedLists[i].options)
		entries := shipped
		if edit != nil {
			if entries, err = edit(list.Entries); err != nil {
				return err
			}
		}
		list.Entries, list.Changed = entries, !slices.Equal(entries, shipped)
		if !list.Changed {
			_, err = tx.ExecContext(ctx, "DELETE FROM dream_idea_lists WHERE account_id=? AND list=?", a.ID, list.ID)
			return err
		}
		raw, err := json.Marshal(entries)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_idea_lists VALUES (?,?,?)
			ON CONFLICT(account_id,list) DO UPDATE SET entries=excluded.entries`, a.ID, list.ID, string(raw))
		return err
	})
	if refused, ok := errors.AsType[invalid](err); ok {
		plugin.Problem(w, http.StatusBadRequest, refused.Error())
		return
	}
	if replyError(w, err) {
		s.Publish(a.ID, "ideas", list)
		plugin.JSON(w, http.StatusOK, list)
	}
}
