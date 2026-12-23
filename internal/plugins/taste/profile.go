package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

// A Ref is something the person likes or dislikes, named as learnt traits name it: kind is "words",
// "models" (an ID), "families" (a model family's key), "loras" (a name), "roles" (a LoRA role of
// the Library's), "shapes" (an orientation: square, landscape or portrait), "resolutions" (a
// gallery Size band's ID, such as "1k-1.5k"), "traits" (one of TraitPairs, such as "loras") or "tags".
// A disliked one marked never is a hard rule, applied everywhere: a word or tag is never included
// and anything else never used. A liked word or tag marked always is its opposite: every prompt
// Studio writes includes it.
type Ref struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Never  bool   `json:"never,omitempty"`
	Always bool   `json:"always,omitempty"`
}

// A Side is what the person likes or dislikes: their own words and the values they pick.
type Side struct {
	Text string `json:"text"`
	Refs []Ref  `json:"refs"`
}

// Preferences are the person's own steering. Likes marked always and dislikes marked never apply everywhere; the rest of
// Likes, Dislikes and what Studio learnt apply only in the areas listed.
type Preferences struct {
	Likes    Side     `json:"likes"`
	Dislikes Side     `json:"dislikes"`
	Areas    []string `json:"areas"`
}

const (
	maxPhrase = 80
	maxText   = 4000
	maxRefs   = 100
)

// How many of each kind of learnt trait show.
var traitLimits = map[string]int{"words": 12, "models": 8, "loras": 8, "shapes": 6, "tags": 12}

var areaNames = []string{"chats", "dream", "suggestions", "writing"}

func defaultPreferences() Preferences {
	return Preferences{Likes: Side{Refs: []Ref{}}, Dislikes: Side{Refs: []Ref{}}, Areas: []string{"dream", "suggestions"}}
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

func hasFold(list []string, v string) bool {
	return slices.ContainsFunc(list, func(o string) bool { return strings.EqualFold(o, v) })
}

// ids lists a side's references of one kind.
func (s Side) ids(kind string) []string {
	var out []string
	for _, r := range s.Refs {
		if r.Kind == kind {
			out = append(out, r.ID)
		}
	}
	return out
}

// split separates the references marked always or never, a side's rules, from the rest.
func (s Side) split() (rules, rest Side) {
	for _, r := range s.Refs {
		if r.Always || r.Never {
			rules.Refs = append(rules.Refs, r)
		} else {
			rest.Refs = append(rest.Refs, r)
		}
	}
	rest.Text = s.Text
	return rules, rest
}

// phrases lists the words and tags a side marks always or never.
func (s Side) phrases() []string {
	var out []string
	for _, r := range s.Refs {
		if (r.Always || r.Never) && (r.Kind == "words" || r.Kind == "tags") {
			out = append(out, r.ID)
		}
	}
	return out
}

// preferenceEdit replaces only the fields it carries.
type preferenceEdit struct {
	Likes    *Side     `json:"likes,omitempty"`
	Dislikes *Side     `json:"dislikes,omitempty"`
	Areas    *[]string `json:"areas,omitempty"`
}

var refKinds = []string{"words", "models", "families", "loras", "roles", "shapes", "resolutions", "traits", "tags"}

// cleanSide trims the text and references, lowercases tags and drops blank and repeated
// references, a trait giving way to its opposite after it; it fails on an unknown kind, a shape
// that isn't an orientation, a resolution that isn't a gallery Size band, a role the Library has
// none of, a trait not of TraitPairs, a word or tag over 80 characters or past a limit.
func cleanSide(s Side) (Side, bool) {
	out := Side{Text: strings.TrimSpace(s.Text), Refs: []Ref{}}
	for _, r := range s.Refs {
		r.ID = strings.Join(strings.Fields(r.ID), " ")
		switch r.Kind {
		case "tags":
			r.ID = strings.ToLower(r.ID)
		case "shapes":
			if !slices.Contains(Orientations, r.ID) {
				return out, false
			}
		case "resolutions":
			if resolutionName(r.ID) == "" {
				return out, false
			}
		case "roles":
			if !slices.Contains(library.Roles, library.Role(r.ID)) {
				return out, false
			}
		case "traits":
			opposite, ok := TraitPairs[r.ID]
			if !ok {
				return out, false
			}
			out.Refs = slices.DeleteFunc(out.Refs, Ref{Kind: "traits", ID: opposite}.same)
		}
		if !slices.Contains(refKinds, r.Kind) || len(r.ID) > 512 || (r.Kind == "words" || r.Kind == "tags") && len([]rune(r.ID)) > maxPhrase {
			return out, false
		}
		if r.ID != "" && !slices.ContainsFunc(out.Refs, r.same) {
			out.Refs = append(out.Refs, r)
		}
	}
	return out, len([]rune(out.Text)) <= maxText && len(out.Refs) <= maxRefs
}

func (r Ref) same(o Ref) bool { return r.Kind == o.Kind && strings.EqualFold(r.ID, o.ID) }

func (e preferenceEdit) apply(p *Preferences) bool {
	// Liking a value takes it out of Dislikes, and the other way round.
	for _, edit := range []struct {
		change      *Side
		mine, other *Side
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
		edit.other.Refs = slices.DeleteFunc(edit.other.Refs, func(r Ref) bool { return slices.ContainsFunc(side.Refs, r.same) })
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

type profile struct {
	Preferences Preferences `json:"preferences"`
	Learnt      learnt      `json:"learnt"`
	Notes       []Note      `json:"notes"`
	// Asks are what they keep asking for or asking to leave out.
	Asks []Ask `json:"asks"`
	// Resolutions are the ranges Likes and Dislikes offer: the gallery's Size bands, by its names.
	Resolutions []resolution `json:"resolutions"`
}

type resolution struct {
	ID   string `json:"id"`
	Name string `json:"name"`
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
		_, out.Asks, err = effective(ctx, tx, account)
		return err
	})
	if err != nil {
		return profile{}, err
	}
	for _, band := range store.GallerySizes {
		out.Resolutions = append(out.Resolutions, resolution{band.ID, band.Label})
	}
	out.Learnt, err = s.explanation(ctx, account)
	return out, err
}

func (s *service) readProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.readProfileOf(w, r, a.ID)
}

func (s *service) readProfileOf(w http.ResponseWriter, r *http.Request, account int64) {
	p, err := s.profile(r.Context(), account)
	if respond(w, err) {
		plugin.JSON(w, 200, p)
	}
}

func (s *service) editProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.editProfileOf(w, r, a.ID)
}

// ownerProfile is an administrator's read or edit of another account's profile (Settings › Admin › Accounts).
func (s *service) ownerProfile(w http.ResponseWriter, r *http.Request, a store.Account) {
	owner, ok := s.owner(w, r, a)
	if !ok {
		return
	}
	if r.Method == http.MethodGet {
		s.readProfileOf(w, r, owner)
	} else {
		s.editProfileOf(w, r, owner)
	}
}

// owner is the existing account a path names, for an administrator.
func (s *service) owner(w http.ResponseWriter, r *http.Request, a store.Account) (int64, bool) {
	if a.Role != store.Administrator {
		respond(w, store.ErrForbidden)
		return 0, false
	}
	owner, ok := plugin.PathID(w, r, "id", "account")
	if !ok {
		return 0, false
	}
	ctx := r.Context()
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", owner).Scan(&owner)
	})
	return owner, respond(w, err)
}

func (s *service) editProfileOf(w http.ResponseWriter, r *http.Request, account int64) {
	var edit preferenceEdit
	if !plugin.Decode(w, r, &edit) {
		return
	}
	ctx := r.Context()
	invalid := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := readPreferences(ctx, tx, account)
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
			ON CONFLICT(account_id) DO UPDATE SET value=excluded.value`, account, string(raw))
		return err
	})
	if invalid {
		plugin.Problem(w, 400, "Keep likes and dislikes under 4,000 characters and 100 entries each, words and tags under 80 characters, and areas known")
		return
	}
	if !respond(w, err) {
		return
	}
	s.Publish(account, "changed", map[string]string{"action": "preferences"})
	s.readProfileOf(w, r, account)
}

// forget resets what Studio learnt for account, keeping the person's preferences unless clear is
// set, and always the patterns they removed, so none of those is learnt again.
func (s *service) forget(ctx context.Context, account int64, clear bool) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		statements := []string{
			"DELETE FROM taste_asks WHERE account_id=?1",
			"DELETE FROM taste_discards WHERE account_id=?1",
			"DELETE FROM taste_ratings WHERE account_id=?1",
			"DELETE FROM taste_work WHERE account_id=?1",
			"DELETE FROM taste_vectors WHERE account_id=?1",
			`INSERT INTO taste_resets(account_id,verdict_cursor,reset_at) VALUES (?1, coalesce(
				(SELECT seq FROM sqlite_sequence WHERE name='media_verdicts'), 0), CAST(unixepoch('subsec')*1000 AS INTEGER))
				ON CONFLICT(account_id) DO UPDATE SET verdict_cursor=excluded.verdict_cursor,reset_at=excluded.reset_at`,
		}
		if clear {
			statements = append(statements, "DELETE FROM taste_profiles WHERE account_id=?1", "DELETE FROM taste_notes WHERE account_id=?1")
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

// resetOwner is an administrator's Reset Learnt Taste for another account (Settings › Admin › Accounts).
func (s *service) resetOwner(w http.ResponseWriter, r *http.Request, a store.Account) {
	owner, ok := s.owner(w, r, a)
	if ok && respond(w, s.forget(r.Context(), owner, false)) {
		s.Publish(owner, "changed", map[string]string{"action": "reset"})
		w.WriteHeader(204)
	}
}

// Steering is what an area's prompt writer receives of an account's taste: the likes marked always,
// the dislikes marked never and the learnt avoidances whatever the area; the other likes and
// dislikes and what Studio learnt while the area is on.
type Steering struct {
	On       bool   `json:"on"`
	Likes    Side   `json:"likes"`
	Dislikes Side   `json:"dislikes"`
	Learnt   string `json:"learnt"`
	Always   Side   `json:"always"`
	Never    Side   `json:"never"`
	// Shapes are the learnt scores of the orientations their liked results had.
	Shapes map[string]float64 `json:"shapes,omitempty"`
	// Explore is whether they ask for variety, in their likes or what they keep asking for.
	Explore bool `json:"explore,omitempty"`
}

// variety are words asking for something new each time.
var variety = []string{"adventurous", "different", "diverse", "eclectic", "experimental", "novel", "surprising", "unexpected", "unique", "varied", "variety"}

// Phrases lists the words and tags never to include.
func (s Steering) Phrases() []string { return s.Never.phrases() }

// Complete is a prompt with each word or tag the account always includes that it doesn't name,
// added at its end; an empty prompt stays empty.
func (s Steering) Complete(prompt string) string {
	if strings.TrimSpace(prompt) == "" {
		return prompt
	}
	for _, phrase := range s.Always.phrases() {
		if !Mentions(prompt, phrase) {
			prompt = strings.TrimRight(prompt, " .,;\n") + ", " + phrase
		}
	}
	return prompt
}

// broken is the first word or tag the account never wants that text names, and the first it always
// wants that text lacks, each "" when none.
func (s *service) broken(ctx context.Context, account int64, text string) (never, missing string, err error) {
	var p Preferences
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, _, err = effective(ctx, tx, account)
		return err
	})
	if i := slices.IndexFunc(p.Dislikes.phrases(), func(phrase string) bool { return Mentions(text, phrase) }); i >= 0 {
		never = p.Dislikes.phrases()[i]
	}
	if i := slices.IndexFunc(p.Likes.phrases(), func(phrase string) bool { return !Mentions(text, phrase) }); i >= 0 {
		missing = p.Likes.phrases()[i]
	}
	return never, missing, err
}

// Lean is how much to favour a model, family, LoRA, role, shape or resolution (kind as a Ref's): none for one marked never,
// double for a liked one and lessWeight for a disliked one while the area's taste is on, else 1.
func (s Steering) Lean(kind, id string) float64 {
	switch {
	case hasFold(s.Never.ids(kind), id):
		return 0
	case hasFold(s.Likes.ids(kind), id):
		return 2
	case hasFold(s.Dislikes.ids(kind), id):
		return lessWeight
	}
	return 1
}

// TraitLean is how much to favour a trait of TraitPairs against its opposite: none for one marked
// never, above 1 for one liked or whose opposite is disliked, below 1 for the reverse, else 1.
func (s Steering) TraitLean(id string) float64 {
	lean, opposite := s.Lean("traits", id), s.Lean("traits", TraitPairs[id])
	if lean == 0 || opposite == 0 {
		return lean * 4
	}
	return lean / opposite
}

// Sampled is the steering with at most n of its liked words and tags, drawn at random, so writers
// rotate through everything they like rather than always leaning on the same few.
func (s Steering) Sampled(rng *rand.Rand, n int) Steering {
	var words, rest []Ref
	for _, r := range s.Likes.Refs {
		if r.Kind == "words" || r.Kind == "tags" {
			words = append(words, r)
		} else {
			rest = append(rest, r)
		}
	}
	s.Likes.Refs = append(rest, prompts.Sample(rng, words, n)...)
	return s
}

// Lines labels the steering for a text model, Always and Never last.
func (s Steering) Lines() []string {
	var lines []string
	add := func(label string, values ...string) {
		if text := strings.Join(slices.DeleteFunc(values, func(v string) bool { return v == "" }), ", "); text != "" {
			lines = append(lines, label+text)
		}
	}
	shapes := func(side Side) []string {
		var out []string
		for _, shape := range side.ids("shapes") {
			out = append(out, orientationNames[shape])
		}
		return out
	}
	traits := func(side Side) []string {
		var out []string
		for _, id := range side.ids("traits") {
			out = append(out, traitNames[id])
		}
		return out
	}
	resolutions := func(side Side) []string {
		var out []string
		for _, id := range side.ids("resolutions") {
			out = append(out, resolutionName(id))
		}
		return out
	}
	add("What they like: ", s.Likes.Text)
	add("More of: ", append(s.Likes.ids("words"), s.Likes.ids("tags")...)...)
	add("Favorite models: ", s.Likes.ids("models")...)
	add("Favorite model families: ", s.Likes.ids("families")...)
	add("Favorite LoRAs: ", s.Likes.ids("loras")...)
	add("Favorite LoRA roles: ", s.Likes.ids("roles")...)
	add("Favorite shapes: ", shapes(s.Likes)...)
	add("Favorite resolutions: ", resolutions(s.Likes)...)
	add("What they dislike: ", s.Dislikes.Text)
	add("Less of: ", append(s.Dislikes.ids("words"), s.Dislikes.ids("tags")...)...)
	add("Use these models less: ", s.Dislikes.ids("models")...)
	add("Use these model families less: ", s.Dislikes.ids("families")...)
	add("Use these LoRAs less: ", s.Dislikes.ids("loras")...)
	add("Use these LoRA roles less: ", s.Dislikes.ids("roles")...)
	add("Use these shapes less: ", shapes(s.Dislikes)...)
	add("Use these resolutions less: ", resolutions(s.Dislikes)...)
	add("Prefer results: ", traits(s.Likes)...)
	add("Prefer fewer results: ", traits(s.Dislikes)...)
	add("Their taste, as Studio learned it: ", s.Learnt)
	add(prompts.AlwaysLead, s.Always.phrases()...)
	add(prompts.NeverLead, s.Phrases()...)
	add("Never use these models: ", s.Never.ids("models")...)
	add("Never use these model families: ", s.Never.ids("families")...)
	add("Never use these LoRAs: ", s.Never.ids("loras")...)
	add("Never use these LoRA roles: ", s.Never.ids("roles")...)
	add("Never use these shapes: ", shapes(s.Never)...)
	add("Never use these resolutions: ", resolutions(s.Never)...)
	add("Never make results: ", traits(s.Never)...)
	return lines
}

var errArea = errors.New("Unknown taste area")

// SteeringFor reads an account's steering for one area (chats, dream, suggestions or writing).
func SteeringFor(ctx context.Context, db *store.Store, account int64, area string) (Steering, error) {
	s := &service{Store: db}
	return s.steering(ctx, account, area)
}

func (s *service) steering(ctx context.Context, account int64, area string) (Steering, error) {
	if !slices.Contains(areaNames, area) {
		return Steering{}, errArea
	}
	var p Preferences
	var asks []Ask
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, asks, err = effective(ctx, tx, account)
		return err
	}); err != nil {
		return Steering{}, err
	}
	always, likes := p.Likes.split()
	never, rest := p.Dislikes.split()
	out := Steering{On: slices.Contains(p.Areas, area), Always: always, Never: never}
	if !out.On {
		return out, nil
	}
	out.Likes, out.Dislikes = likes, rest
	out.Explore = slices.ContainsFunc(slices.Concat([]string{p.Likes.Text}, p.Likes.ids("words"), phrasesOf(asks, want)), func(text string) bool {
		return slices.ContainsFunc(variety, func(word string) bool { return Mentions(text, word) })
	})
	samples, _, err := s.samples(ctx, account)
	if err != nil {
		return out, err
	}
	liked, disliked := traits(samples, p)
	learnt := map[string][]string{}
	out.Shapes = map[string]float64{}
	for _, t := range liked {
		if t.Kind == "shapes" {
			out.Shapes[t.Name] = t.Score
		}
		if !owned(p, t) {
			learnt[t.Kind] = append(learnt[t.Kind], t.Name)
		}
	}
	for _, t := range disliked {
		if !owned(p, t) && t.Kind == "words" {
			learnt["away"] = append(learnt["away"], t.Name)
		}
	}
	var parts []string
	for _, part := range []struct {
		label string
		list  []string
	}{{"Likes ", learnt["words"]}, {"Often asks for ", phrasesOf(asks, want)}, {"Leans away from ", learnt["away"]},
		{"Liked models: ", learnt["models"][:min(3, len(learnt["models"]))]}, {"Liked LoRAs: ", learnt["loras"][:min(3, len(learnt["loras"]))]}} {
		if len(part.list) > 0 {
			parts = append(parts, part.label+strings.Join(part.list, ", ")+".")
		}
	}
	out.Learnt = strings.Join(parts, " ")
	return out, nil
}
