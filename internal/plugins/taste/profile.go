package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// Marks are what Favourites and Prefer Less name: learnt words, models, LoRAs, shapes
// (width-over-height ratios such as "0.67") and caption tags.
type Marks struct {
	Words  []string `json:"words"`
	Models []string `json:"models"`
	LoRAs  []string `json:"loras"`
	Shapes []string `json:"shapes"`
	Tags   []string `json:"tags"`
}

// Area is where taste applies: whether it uses what Studio learnt and the notes, and the
// guidance always sent with its work.
type Area struct {
	Taste    bool   `json:"taste"`
	Guidance string `json:"guidance"`
}

type Areas struct {
	Dream       Area `json:"dream"`
	Suggestions Area `json:"suggestions"`
	Writing     Area `json:"writing"`
	Chats       Area `json:"chats"`
}

// Preferences are the person's own steering. Exclusions apply everywhere, whatever an area's switch.
type Preferences struct {
	Notes      string   `json:"notes"`
	Favourites Marks    `json:"favourites"`
	Less       Marks    `json:"less"`
	Exclusions []string `json:"exclusions"`
	Areas      Areas    `json:"areas"`
}

const (
	maxPhrase     = 80
	maxNotes      = 2000
	maxGuidance   = 300
	maxExclusions = 40
	// A Prefer Less mark keeps a quarter of what a liked item teaches; a favourite doubles it.
	lessWeight      = 0.25
	favouriteWeight = 2
)

var markLimits = map[string]int{"words": 12, "models": 8, "loras": 8, "shapes": 6, "tags": 12}

func defaultPreferences() Preferences {
	return Preferences{Areas: Areas{Dream: Area{Taste: true}, Suggestions: Area{Taste: true}}}
}

func (a *Areas) area(name string) (*Area, bool) {
	switch name {
	case "dream":
		return &a.Dream, true
	case "suggestions":
		return &a.Suggestions, true
	case "writing":
		return &a.Writing, true
	case "chats":
		return &a.Chats, true
	}
	return nil, false
}

func (m *Marks) lists() map[string]*[]string {
	return map[string]*[]string{"words": &m.Words, "models": &m.Models, "loras": &m.LoRAs, "shapes": &m.Shapes, "tags": &m.Tags}
}

func readPreferences(ctx context.Context, tx *sql.Tx, account int64) (Preferences, error) {
	p := defaultPreferences()
	var raw string
	err := tx.QueryRowContext(ctx, "SELECT value FROM taste_profiles WHERE account_id=?", account).Scan(&raw)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &p)
	} else if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	for _, list := range append(slices.Collect(maps.Values(p.Favourites.lists())), append(slices.Collect(maps.Values(p.Less.lists())), &p.Exclusions)...) {
		if *list == nil {
			*list = []string{}
		}
	}
	return p, err
}

// phrases trims, drops blanks and case-insensitive repeats, and fails past limit or a long entry.
func phrases(values []string, limit int, lower bool) ([]string, bool) {
	out := []string{}
	for _, v := range values {
		v = strings.Join(strings.Fields(v), " ")
		if lower {
			v = strings.ToLower(v)
		}
		if v == "" || slices.ContainsFunc(out, func(o string) bool { return strings.EqualFold(o, v) }) {
			continue
		}
		if len([]rune(v)) > maxPhrase {
			return nil, false
		}
		out = append(out, v)
	}
	return out, len(out) <= limit
}

func cleanMarks(m *Marks) bool {
	for kind, list := range m.lists() {
		values, ok := phrases(*list, markLimits[kind], kind == "tags")
		if !ok {
			return false
		}
		if kind == "shapes" {
			for i, v := range values {
				ratio, err := strconv.ParseFloat(v, 64)
				if err != nil || !(ratio > 0) || ratio > 100 {
					return false
				}
				values[i] = strconv.FormatFloat(float64(int(ratio*100+0.5))/100, 'f', -1, 64)
			}
			values = slices.Compact(values)
		}
		*list = values
	}
	return true
}

// preferenceEdit changes only the fields it carries.
type preferenceEdit struct {
	Notes      *string             `json:"notes,omitempty"`
	Favourites *Marks              `json:"favourites,omitempty"`
	Less       *Marks              `json:"less,omitempty"`
	Exclusions *[]string           `json:"exclusions,omitempty"`
	Areas      map[string]areaEdit `json:"areas,omitempty"`
}

type areaEdit struct {
	Taste    *bool   `json:"taste,omitempty"`
	Guidance *string `json:"guidance,omitempty"`
}

func (e preferenceEdit) apply(p *Preferences) bool {
	if e.Notes != nil {
		p.Notes = strings.TrimSpace(*e.Notes)
		if len([]rune(p.Notes)) > maxNotes {
			return false
		}
	}
	for _, change := range []struct{ from, to *Marks }{{e.Favourites, &p.Favourites}, {e.Less, &p.Less}} {
		if change.from != nil {
			if !cleanMarks(change.from) {
				return false
			}
			*change.to = *change.from
		}
	}
	if e.Exclusions != nil {
		list, ok := phrases(*e.Exclusions, maxExclusions, false)
		if !ok {
			return false
		}
		p.Exclusions = list
	}
	for name, change := range e.Areas {
		area, ok := p.Areas.area(name)
		if !ok {
			return false
		}
		if change.Taste != nil {
			area.Taste = *change.Taste
		}
		if change.Guidance != nil {
			area.Guidance = strings.TrimSpace(*change.Guidance)
			if len([]rune(area.Guidance)) > maxGuidance {
				return false
			}
		}
	}
	return true
}

type profile struct {
	Preferences Preferences    `json:"preferences"`
	Learnt      map[string]any `json:"learnt"`
}

func (s *service) profile(ctx context.Context, account int64) (profile, error) {
	var p Preferences
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = readPreferences(ctx, tx, account)
		return err
	})
	if err != nil {
		return profile{}, err
	}
	learnt, err := s.explanation(ctx, account)
	return profile{p, learnt}, err
}

func (s *service) readProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	p, err := s.profile(r.Context(), a.ID)
	if respond(w, err) {
		plugin.JSON(w, 200, p)
	}
}

func (s *service) editProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	var edit preferenceEdit
	if !plugin.Decode(w, r, &edit) {
		return
	}
	ctx := r.Context()
	invalid := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := readPreferences(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		if !edit.apply(&p) {
			invalid = true
			return nil
		}
		raw, err := json.Marshal(p)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?,?)
			ON CONFLICT(account_id) DO UPDATE SET value=excluded.value`, a.ID, string(raw))
		return err
	})
	if invalid {
		plugin.Problem(w, 400, "Keep notes under 2,000 characters, guidance under 300, entries under 80 and lists within their limits, in a known area")
		return
	}
	if !respond(w, err) {
		return
	}
	s.Publish(a.ID, "changed", map[string]string{"action": "preferences"})
	s.readProfile(w, r, a)
}

// forget resets what Studio learnt for account, keeping the person's preferences unless clear is set.
func (s *service) forget(ctx context.Context, account int64, clear bool) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		statements := []string{
			"DELETE FROM taste_ratings WHERE account_id=?1",
			"DELETE FROM taste_work WHERE account_id=?1",
			"DELETE FROM taste_vectors WHERE account_id=?1",
			`INSERT INTO taste_resets VALUES (?1, coalesce(
				(SELECT seq FROM sqlite_sequence WHERE name='media_verdicts'), 0))
				ON CONFLICT(account_id) DO UPDATE SET verdict_cursor=excluded.verdict_cursor`,
		}
		if clear {
			statements = append(statements, "DELETE FROM taste_profiles WHERE account_id=?1")
		}
		for _, statement := range statements {
			if _, err := tx.ExecContext(ctx, statement, account); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *service) resetLearnt(w http.ResponseWriter, r *http.Request, a store.Account) {
	if respond(w, s.forget(r.Context(), a.ID, false)) {
		s.Publish(a.ID, "changed", map[string]string{"action": "reset"})
		w.WriteHeader(204)
	}
}

func (s *service) clearProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	if respond(w, s.forget(r.Context(), a.ID, true)) {
		s.Publish(a.ID, "changed", map[string]string{"action": "cleared"})
		w.WriteHeader(204)
	}
}

// resetOwner is an administrator's Reset Learnt Taste for another account (Settings › Users).
func (s *service) resetOwner(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		respond(w, store.ErrForbidden)
		return
	}
	owner, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || owner <= 0 {
		plugin.Problem(w, 400, "Invalid account ID")
		return
	}
	ctx := r.Context()
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", owner).Scan(&owner)
	})
	if respond(w, err) && respond(w, s.forget(ctx, owner, false)) {
		s.Publish(owner, "changed", map[string]string{"action": "reset"})
		w.WriteHeader(204)
	}
}

// steer applies the person's preferences to training samples: an excluded subject teaches no
// liking, Prefer Less keeps a quarter of it and a favourite doubles it.
func steer(samples []sample, p Preferences) {
	has := func(text string, values []string) bool {
		return slices.ContainsFunc(values, func(v string) bool { return strings.Contains(text, strings.ToLower(v)) })
	}
	model := func(name string, values []string) bool {
		return slices.ContainsFunc(values, func(v string) bool { return strings.EqualFold(v, name) })
	}
	for i := range samples {
		item := &samples[i]
		if item.weight <= 0 {
			continue
		}
		text := strings.ToLower(item.prompt + " " + item.title + " " + item.tags)
		switch {
		case has(text, p.Exclusions):
			item.weight = 0
		case has(text, p.Less.Words) || has(text, p.Less.Tags) || model(item.model, p.Less.Models):
			item.weight *= lessWeight
		case has(text, p.Favourites.Words) || has(text, p.Favourites.Tags) || model(item.model, p.Favourites.Models):
			item.weight *= favouriteWeight
		}
	}
}

// owned reports whether the person already marked or excluded a learnt trait, which then
// shows as theirs rather than as learnt.
func owned(p Preferences, t trait) bool {
	lists := [][]string{p.Exclusions}
	if t.Kind == "models" {
		lists = append(lists, p.Favourites.Models, p.Less.Models)
	} else {
		lists = append(lists, p.Favourites.Words, p.Less.Words, p.Favourites.Tags, p.Less.Tags)
	}
	return slices.ContainsFunc(lists, func(list []string) bool {
		return slices.ContainsFunc(list, func(v string) bool { return strings.EqualFold(v, t.Name) })
	})
}

// Steering is what an area's prompt writer receives of an account's taste: guidance and
// exclusions always, notes, favourites, Prefer Less and what Studio learnt while the area is on.
type Steering struct {
	On         bool     `json:"on"`
	Guidance   string   `json:"guidance"`
	Notes      string   `json:"notes"`
	Learnt     string   `json:"learnt"`
	Favourites Marks    `json:"favourites"`
	Less       Marks    `json:"less"`
	Exclusions []string `json:"exclusions"`
}

// Lines labels the steering for a text model, guidance first and exclusions last.
func (s Steering) Lines() []string {
	var lines []string
	add := func(label, text string) {
		if text != "" {
			lines = append(lines, label+text)
		}
	}
	more := append(slices.Clone(s.Favourites.Words), s.Favourites.Tags...)
	less := append(slices.Clone(s.Less.Words), s.Less.Tags...)
	add("Their guidance: ", s.Guidance)
	add("Their notes: ", s.Notes)
	add("More of: ", strings.Join(more, ", "))
	add("Less of: ", strings.Join(less, ", "))
	add("Their taste, as Studio learnt it: ", s.Learnt)
	add("Never include these or anything equivalent: ", strings.Join(s.Exclusions, ", "))
	return lines
}

var errArea = errors.New("unknown taste area")

// SteeringFor reads an account's steering for one area (dream, suggestions, writing or chats).
func SteeringFor(ctx context.Context, db *store.Store, account int64, area string) (Steering, error) {
	s := &service{Services: plugin.Services{Store: db}}
	return s.steering(ctx, account, area)
}

func (s *service) steering(ctx context.Context, account int64, name string) (Steering, error) {
	var p Preferences
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = readPreferences(ctx, tx, account)
		return err
	}); err != nil {
		return Steering{}, err
	}
	area, ok := p.Areas.area(name)
	if !ok {
		return Steering{}, errArea
	}
	out := Steering{On: area.Taste, Guidance: area.Guidance, Exclusions: p.Exclusions}
	if !out.On {
		return out, nil
	}
	out.Notes, out.Favourites, out.Less = p.Notes, p.Favourites, p.Less
	samples, err := s.training(ctx, account)
	if err != nil {
		return out, err
	}
	liked, disliked := traits(samples)
	var likes, models, away []string
	for _, t := range liked {
		if !owned(p, t) {
			if t.Kind == "models" {
				models = append(models, t.Name)
			} else {
				likes = append(likes, t.Name)
			}
		}
	}
	for _, t := range disliked {
		if !owned(p, t) && t.Kind == "words" {
			away = append(away, t.Name)
		}
	}
	var parts []string
	for _, part := range []struct {
		label string
		list  []string
	}{{"Likes ", likes}, {"Leans away from ", away}, {"Liked models: ", models[:min(3, len(models))]}} {
		if len(part.list) > 0 {
			parts = append(parts, part.label+strings.Join(part.list, ", ")+".")
		}
	}
	out.Learnt = strings.Join(parts, " ")
	return out, nil
}
