package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// cast is who a project's people are: saved characters, by ID, and those chosen in Taste. A
// deleted character's ID stays, naming no one, so the project's history reads as it was.
type cast struct {
	Characters []int64 `json:"characters,omitempty"`
	Taste      bool    `json:"taste,omitempty"`
}

var errCharacter = plugin.ToolError{Message: "Choose the project's characters from your own"}

// owned refuses characters newly added to a project that aren't the account's.
func (c cast) owned(ctx context.Context, tx *sql.Tx, account int64, before cast) error {
	characters, err := store.CharactersByID(ctx, tx, account, c.Characters)
	if err != nil {
		return err
	}
	for _, id := range c.Characters {
		if !slices.Contains(before.Characters, id) &&
			!slices.ContainsFunc(characters, func(x store.Character) bool { return x.ID == id }) {
			return errCharacter
		}
	}
	return nil
}

// people are a cast's own characters and the others it draws from Taste's, as they stand now.
func (s *service) people(ctx context.Context, tx *sql.Tx, account int64, c cast) (own, drawn []store.Character, err error) {
	if own, err = store.CharactersByID(ctx, tx, account, c.Characters); err != nil || !c.Taste {
		return own, nil, err
	}
	drawn, err = s.Taste.Characters(ctx, tx, account)
	return own, slices.DeleteFunc(drawn, func(x store.Character) bool { return slices.Contains(c.Characters, x.ID) }), err
}

// sketches are characters' appearances, each in one short line.
func sketches(characters []store.Character) []string {
	lines := make([]string, len(characters))
	for i, c := range characters {
		lines[i] = c.Sketch()
	}
	return lines
}

// castLines are a cast as a model reads it after the brief.
func (s *service) castLines(ctx context.Context, tx *sql.Tx, account int64, c cast) ([]string, error) {
	own, drawn, err := s.people(ctx, tx, account, c)
	if err != nil || len(own)+len(drawn) == 0 {
		return nil, err
	}
	return append([]string{"Anyone shown is one of these people, though not all need appear:"}, describe(append(own, drawn...))...), nil
}

// optionLines are castLines of a project's stored options.
func (s *service) optionLines(ctx context.Context, tx *sql.Tx, account int64, raw []byte) ([]string, error) {
	var o options
	if err := json.Unmarshal(raw, &o); err != nil {
		return nil, err
	}
	return s.castLines(ctx, tx, account, o.Cast)
}

// describe names each character with their appearance.
func describe(characters []store.Character) []string {
	lines := make([]string, len(characters))
	for i, c := range characters {
		lines[i] = c.Name + ": " + strings.Join(strings.Fields(c.Appearance), " ")
	}
	return lines
}

// castReferences are the characters' pictures a model takes as references: everyone's first, then
// their second, up to the model's limit, and none on a model that takes none.
func castReferences(kind string, characters []store.Character, card queue.Capabilities) []store.Reference {
	limit := card.References
	if kind == "video" {
		limit = card.VideoReferences
	}
	var out []store.Reference
	for i := range 2 {
		for _, c := range characters {
			if pictures := c.References(); i < len(pictures) && len(out) < limit {
				out = append(out, store.Reference{ID: pictures[i], Role: "reference"})
			}
		}
	}
	return out
}
