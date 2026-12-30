package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Preferences are the person's own steering. Likes marked always and dislikes marked never apply everywhere; the rest of
// Likes, Dislikes and what Studio learnt apply only in the areas listed.
type Preferences struct {
	Likes    taste.Side `json:"likes"`
	Dislikes taste.Side `json:"dislikes"`
	Areas    []string   `json:"areas"`
}

const (
	maxPhrase = 80
	maxText   = 4000
	maxRefs   = 100
)

// How many of each kind of learnt trait show.
var traitLimits = map[string]int{"words": 12, "models": 8, "loras": 8, "shapes": 6, "tags": 12}

// steeredLimits are how many of each a writer's steering draws from: more words than show, so it
// isn't told the same few each time.
var steeredLimits = func() map[string]int {
	limits := maps.Clone(traitLimits)
	limits["words"] *= 3
	return limits
}()

var areaNames = []string{"chats", "dream", "suggestions", "writing"}

func defaultPreferences() Preferences {
	return Preferences{Likes: taste.Side{Refs: []taste.Ref{}}, Dislikes: taste.Side{Refs: []taste.Ref{}}, Areas: []string{"dream", "suggestions"}}
}

func readPreferences(ctx context.Context, tx *sql.Tx, account int64) (Preferences, error) {
	p := defaultPreferences()
	var raw string
	err := tx.QueryRowContext(ctx, "SELECT value FROM taste_profiles WHERE account_id=?", account).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return p, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &p)
	}
	return p, err
}

// preferenceEdit replaces only the fields it carries.
type preferenceEdit struct {
	Likes    *taste.Side `json:"likes,omitempty"`
	Dislikes *taste.Side `json:"dislikes,omitempty"`
	Areas    *[]string   `json:"areas,omitempty"`
}

var refKinds = []string{"words", "models", "families", "loras", "roles", "shapes", "resolutions", "traits", "tags"}

// cleanSide trims the text and references, lowercases tags and drops blank and repeated
// references, a trait giving way to its opposite after it; it fails on an unknown kind, a shape
// that isn't an orientation, a resolution that isn't a gallery Size band, a role the Library has
// none of, a trait not of TraitPairs, a word or tag over 80 characters or past a limit.
func cleanSide(s taste.Side) (taste.Side, bool) {
	out := taste.Side{Text: strings.TrimSpace(s.Text), Refs: []taste.Ref{}}
	for _, r := range s.Refs {
		r.ID = strings.Join(strings.Fields(r.ID), " ")
		switch r.Kind {
		case "tags":
			r.ID = strings.ToLower(r.ID)
		case "shapes":
			if !slices.Contains(taste.Orientations, r.ID) {
				return out, false
			}
		case "resolutions":
			if taste.ResolutionName(r.ID) == "" {
				return out, false
			}
		case "roles":
			if !slices.Contains(library.Roles, library.Role(r.ID)) {
				return out, false
			}
		case "traits":
			opposite, ok := taste.TraitPairs[r.ID]
			if !ok {
				return out, false
			}
			out.Refs = slices.DeleteFunc(out.Refs, taste.Ref{Kind: "traits", ID: opposite}.Same)
		}
		if !slices.Contains(refKinds, r.Kind) || len(r.ID) > 512 || (r.Kind == "words" || r.Kind == "tags") && len([]rune(r.ID)) > maxPhrase {
			return out, false
		}
		if r.ID != "" && !slices.ContainsFunc(out.Refs, r.Same) {
			out.Refs = append(out.Refs, r)
		}
	}
	return out, len([]rune(out.Text)) <= maxText && len(out.Refs) <= maxRefs
}

func (e preferenceEdit) apply(p *Preferences) bool {
	// Liking a value takes it out of Dislikes, and the other way round.
	for _, edit := range []struct {
		change      *taste.Side
		mine, other *taste.Side
	}{{e.Likes, &p.Likes, &p.Dislikes}, {e.Dislikes, &p.Dislikes, &p.Likes}} {
		if edit.change == nil {
			continue
		}
		side, ok := cleanSide(*edit.change)
		if !ok {
			return false
		}
		// Only a liked word or tag is marked always, and only a dislike never.
		for i, r := range side.Refs {
			likes := edit.mine == &p.Likes
			side.Refs[i].Always = r.Always && likes && (r.Kind == "words" || r.Kind == "tags")
			side.Refs[i].Never = r.Never && !likes
		}
		*edit.mine = side
		edit.other.Refs = slices.DeleteFunc(edit.other.Refs, func(r taste.Ref) bool { return slices.ContainsFunc(side.Refs, r.Same) })
	}
	if e.Areas != nil {
		for _, name := range *e.Areas {
			if !slices.Contains(areaNames, name) {
				return false
			}
		}
		p.Areas = slices.DeleteFunc(slices.Clone(areaNames), func(name string) bool { return !slices.Contains(*e.Areas, name) })
	}
	return true
}

// editPreferences applies edit to an account's preferences, reporting false when it is invalid.
func editPreferences(ctx context.Context, tx *sql.Tx, account int64, edit preferenceEdit) (bool, error) {
	p, err := readPreferences(ctx, tx, account)
	if err != nil || !edit.apply(&p) {
		return false, err
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return false, err
	}
	// An old cast stays while Dream is off, for its migration to make character cards of.
	_, err = tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET value=
		iif(json_type(value,'$.cast') IS NULL,excluded.value,json_set(excluded.value,'$.cast',json_extract(value,'$.cast')))`, account, string(raw))
	return err == nil, err
}

type profile struct {
	Preferences Preferences  `json:"preferences"`
	Learnt      learnt       `json:"learnt"`
	Notes       []taste.Note `json:"notes"`
	// Asks are what they keep asking for or asking to leave out.
	Asks []Ask `json:"asks"`
	// Suggestions are the tidy-ups of these lists waiting for the person.
	Suggestions []Suggestion `json:"suggestions"`
	// Resolutions are the ranges Likes and Dislikes offer: the gallery's Size bands, by its names.
	Resolutions []resolution `json:"resolutions"`
}

type resolution struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (s *service) enabledAreas() []string {
	var out []string
	if s.Enabled("chat") {
		out = append(out, "chats")
	}
	if s.Enabled("dream") {
		out = append(out, "dream")
	}
	return append(out, "suggestions", "writing")
}

func (s *service) profile(ctx context.Context, account int64) (profile, error) {
	var out profile
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if out.Preferences, err = readPreferences(ctx, tx, account); err != nil {
			return err
		}
		if out.Notes, err = Notes(ctx, tx, account, maxNotes); err != nil {
			return err
		}
		if _, out.Asks, err = effective(ctx, tx, account); err != nil {
			return err
		}
		out.Suggestions, err = readSuggestions(ctx, tx, account, "status='pending'")
		return err
	})
	if err != nil {
		return profile{}, err
	}
	allowed := s.enabledAreas()
	out.Preferences.Areas = slices.DeleteFunc(slices.Clone(out.Preferences.Areas), func(a string) bool { return !slices.Contains(allowed, a) })
	for _, band := range store.GallerySizes {
		out.Resolutions = append(out.Resolutions, resolution{band.ID, band.Label})
	}
	out.Asks = slices.DeleteFunc(out.Asks, func(a Ask) bool { return !a.visual() })
	out.Learnt, err = s.explanation(ctx, account)
	return out, err
}

func (s *service) readProfile(ctx context.Context, a accounts.Account, _ plugin.None) (profile, error) {
	return s.profile(ctx, a.ID)
}

func (s *service) editProfile(ctx context.Context, a accounts.Account, in preferenceEdit) (profile, error) {
	return s.editProfileOf(ctx, a.ID, in)
}

// ownerNamed is another account an administrator works on (Administration › Users).
type ownerNamed struct {
	ID int64 `json:"-" path:"id" label:"account"`
}

type ownerEdit struct {
	ownerNamed
	preferenceEdit
}

func (s *service) readOwner(ctx context.Context, a accounts.Account, in ownerNamed) (profile, error) {
	if err := s.mayManage(ctx, a, in); err != nil {
		return profile{}, err
	}
	return s.profile(ctx, in.ID)
}

func (s *service) editOwner(ctx context.Context, a accounts.Account, in ownerEdit) (profile, error) {
	if err := s.mayManage(ctx, a, in.ownerNamed); err != nil {
		return profile{}, err
	}
	return s.editProfileOf(ctx, in.ID, in.preferenceEdit)
}

// mayManage refuses anyone but an administrator, and an account that doesn't exist.
func (s *service) mayManage(ctx context.Context, a accounts.Account, in ownerNamed) error {
	if a.Role != accounts.Administrator {
		return accounts.ErrForbidden
	}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", in.ID).Scan(&in.ID)
	})
	return plugin.Missing(err, notFound)
}

func (s *service) editProfileOf(ctx context.Context, account int64, edit preferenceEdit) (profile, error) {
	valid := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		valid, err = editPreferences(ctx, tx, account, edit)
		return err
	})
	if err == nil && !valid {
		return profile{}, plugin.ToolError{Message: "Keep likes and dislikes under 4,000 characters and 100 entries each, words and tags under 80 characters, and areas known"}
	}
	if err != nil {
		return profile{}, err
	}
	plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "preferences"})
	return s.profile(ctx, account)
}

// forget resets what Studio learnt for account, keeping the person's preferences unless clear is
// set, and always the patterns they removed, so none of those is learnt again.
func (s *service) forget(ctx context.Context, account int64, clear bool) error {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		statements := []string{
			"DELETE FROM taste_asks WHERE account_id=?1",
			"DELETE FROM taste_ask_aliases WHERE account_id=?1",
			// Refused tidy-ups stay refused.
			"DELETE FROM taste_suggestions WHERE account_id=?1 AND status<>'refused'",
			"DELETE FROM taste_discards WHERE account_id=?1",
			"DELETE FROM taste_ratings WHERE account_id=?1",
			"DELETE FROM taste_themes WHERE account_id=?1",
			"DELETE FROM taste_vectors WHERE account_id=?1",
			`INSERT INTO taste_resets(account_id,verdict_cursor,reset_at) VALUES (?1, coalesce(
				(SELECT seq FROM sqlite_sequence WHERE name='media_verdicts'), 0), CAST(unixepoch('subsec')*1000 AS INTEGER))
				ON CONFLICT(account_id) DO UPDATE SET verdict_cursor=excluded.verdict_cursor,reset_at=excluded.reset_at`,
		}
		if clear {
			statements = append(statements, "DELETE FROM taste_profiles WHERE account_id=?1", "DELETE FROM taste_notes WHERE account_id=?1",
				"DELETE FROM taste_suggestions WHERE account_id=?1", "DELETE FROM taste_seen WHERE account_id=?1")
		}
		for _, statement := range statements {
			if _, err := tx.ExecContext(ctx, statement, account); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		action := "reset"
		if clear {
			action = "cleared"
		}
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: action})
	}
	return err
}

func (s *service) resetLearnt(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, s.forget(ctx, a.ID, false)
}

func (s *service) clearProfile(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, s.forget(ctx, a.ID, true)
}

// resetOwner is an administrator's Reset Learnt Taste for another account (Administration › Users).
func (s *service) resetOwner(ctx context.Context, a accounts.Account, in ownerNamed) (plugin.None, error) {
	if err := s.mayManage(ctx, a, in); err != nil {
		return plugin.None{}, err
	}
	return plugin.None{}, s.forget(ctx, in.ID, false)
}

// variety are words asking for something new each time.
var variety = []string{"adventurous", "different", "diverse", "eclectic", "experimental", "novel", "surprising", "unexpected", "unique", "varied", "variety"}

// broken is the first word or tag the account never wants that text names, and the first it always
// wants that text lacks, each "" when none.
func (s *service) broken(ctx context.Context, account int64, text string) (never, missing []string, err error) {
	var p Preferences
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, _, err = effective(ctx, tx, account)
		return err
	})
	for _, phrase := range p.Dislikes.Phrases() {
		if taste.Names(text, phrase) {
			never = append(never, phrase)
		}
	}
	for _, phrase := range p.Likes.Phrases() {
		if !taste.Mentions(text, phrase) {
			missing = append(missing, phrase)
		}
	}
	return never, missing, err
}

var errArea = errors.New("Unknown taste area")

// steering reads an account's steering for one area (chats, dream, suggestions or writing).
func (s *service) steering(ctx context.Context, account int64, area string) (taste.Steering, error) {
	if area != "" && !slices.Contains(areaNames, area) {
		return taste.Steering{}, errArea
	}
	var p Preferences
	var asks []Ask
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, asks, err = effective(ctx, tx, account)
		return err
	}); err != nil {
		return taste.Steering{}, err
	}
	always, likes := p.Likes.Split()
	never, rest := p.Dislikes.Split()
	out := taste.Steering{On: area != "" && slices.Contains(p.Areas, area), Always: always, Never: never}
	if !out.On {
		return out, nil
	}
	out.Likes, out.Dislikes = likes, rest
	// Asking for variety explores further, but only what a picture can show is written into prompts.
	out.Explore = slices.ContainsFunc(slices.Concat([]string{p.Likes.Text}, p.Likes.IDs("words"), phrasesOf(asks, want)), func(text string) bool {
		return slices.ContainsFunc(variety, func(word string) bool { return taste.Mentions(text, word) })
	})
	asks = slices.DeleteFunc(asks, func(a Ask) bool { return !a.visual() })
	samples, _, err := s.samples(ctx, account)
	if err != nil {
		return out, err
	}
	liked, disliked, _, err := s.learned(ctx, account, samples, p, steeredLimits)
	if err != nil {
		return out, err
	}
	learnt := map[string][]string{}
	out.Shapes = map[string]float64{}
	for _, t := range liked {
		if t.Kind == "shapes" {
			out.Shapes[t.Name] = t.Score
		}
		if owned(p, t) {
			continue
		}
		if t.Kind == "themes" {
			out.Themes = append(out.Themes, taste.Theme{Name: t.Name, Example: t.example})
		} else {
			learnt[t.Kind] = append(learnt[t.Kind], t.Name)
		}
	}
	for _, t := range disliked {
		switch {
		case owned(p, t):
		case t.Kind == "themes":
			out.Away = append(out.Away, taste.Theme{Name: t.Name, Example: t.example})
		case t.Kind == "words":
			learnt["away"] = append(learnt["away"], t.Name)
		}
	}
	var parts []string
	for _, part := range []struct {
		label string
		list  []string
	}{{"Often asks for ", phrasesOf(asks, want)}, {"Leans away from ", learnt["away"]},
		{"Liked models: ", learnt["models"][:min(3, len(learnt["models"]))]}, {"Liked LoRAs: ", learnt["loras"][:min(3, len(learnt["loras"]))]}} {
		if len(part.list) > 0 {
			parts = append(parts, part.label+strings.Join(part.list, ", ")+".")
		}
	}
	out.Learnt, out.LearntWords = strings.Join(parts, " "), learnt["words"]
	return out, nil
}
