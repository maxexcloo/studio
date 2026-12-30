// Package preferences is what a person tells Taste, or shows it by asking: their likes, dislikes and the areas
// they apply in, their notes, and what they keep asking for or keep asking to leave out.
package preferences

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
)

// Service edits a person's notes and reads their requests.
type Service struct{ plugin.Services }

func New(deps plugin.Services) *Service { return &Service{deps} }

// Applies reports whether an account's taste is on for an area, reading only its preferences.
func Applies(ctx context.Context, tx *sql.Tx, account int64, area string) (bool, error) {
	p, err := Read(ctx, tx, account)
	return slices.Contains(p.Areas, area), err
}

// Preferences are the person's own steering. Likes marked always and dislikes marked never apply everywhere; the rest of
// Likes, Dislikes and what Studio learnt apply only in the areas listed.
type Preferences struct {
	Likes    taste.Side `json:"likes"`
	Dislikes taste.Side `json:"dislikes"`
	Areas    []string   `json:"areas"`
}

const (
	maxText = 4000
	maxRefs = 100
)

var AreaNames = []string{"chats", "dream", "suggestions", "writing"}

func Defaults() Preferences {
	return Preferences{Likes: taste.Side{Refs: []taste.Ref{}}, Dislikes: taste.Side{Refs: []taste.Ref{}}, Areas: []string{"dream", "suggestions"}}
}

func Read(ctx context.Context, tx *sql.Tx, account int64) (Preferences, error) {
	p := Defaults()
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

// PreferenceEdit replaces only the fields it carries.
type PreferenceEdit struct {
	Likes    *taste.Side `json:"likes,omitempty"`
	Dislikes *taste.Side `json:"dislikes,omitempty"`
	Areas    *[]string   `json:"areas,omitempty"`
}

var RefKinds = []string{"words", "models", "families", "loras", "roles", "shapes", "resolutions", "traits", "tags"}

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
			if !slices.Contains(loras.Roles, loras.Role(r.ID)) {
				return out, false
			}
		case "traits":
			opposite, ok := taste.TraitPairs[r.ID]
			if !ok {
				return out, false
			}
			out.Refs = slices.DeleteFunc(out.Refs, taste.Ref{Kind: "traits", ID: opposite}.Same)
		}
		if !slices.Contains(RefKinds, r.Kind) || len(r.ID) > 512 || (r.Kind == "words" || r.Kind == "tags") && len([]rune(r.ID)) > phrases.MaxPhrase {
			return out, false
		}
		if r.ID != "" && !slices.ContainsFunc(out.Refs, r.Same) {
			out.Refs = append(out.Refs, r)
		}
	}
	return out, len([]rune(out.Text)) <= maxText && len(out.Refs) <= maxRefs
}

func (e PreferenceEdit) apply(p *Preferences) bool {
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
			if !slices.Contains(AreaNames, name) {
				return false
			}
		}
		p.Areas = slices.DeleteFunc(slices.Clone(AreaNames), func(name string) bool { return !slices.Contains(*e.Areas, name) })
	}
	return true
}

// Edit applies edit to an account's preferences, reporting false when it is invalid.
func Edit(ctx context.Context, tx *sql.Tx, account int64, edit PreferenceEdit) (bool, error) {
	p, err := Read(ctx, tx, account)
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

func inserted(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

const NotFound = "Taste item not found"
