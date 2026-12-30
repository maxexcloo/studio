package projects

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

var ErrCharacter = plugin.ToolError{Message: "Choose the project's characters from your own"}

// castOwned refuses characters newly added to a project that aren't the account's.
func castOwned(ctx context.Context, tx *sql.Tx, account int64, c, before wire.Cast) error {
	owned, err := characters.CharactersByID(ctx, tx, account, c.Characters)
	if err != nil {
		return err
	}
	for _, id := range c.Characters {
		if !slices.Contains(before.Characters, id) &&
			!slices.ContainsFunc(owned, func(x characters.Character) bool { return x.ID == id }) {
			return ErrCharacter
		}
	}
	return nil
}

// CastLines are a cast, as it stands now, as a model reads it after the brief.
func CastLines(ctx context.Context, tx *sql.Tx, account int64, c wire.Cast) ([]string, error) {
	characters, err := characters.CharactersByID(ctx, tx, account, c.Characters)
	if err != nil || len(characters) == 0 {
		return nil, err
	}
	return append([]string{"Anyone shown is one of these people, though not all need appear:"}, Describe(characters)...), nil
}

// OptionLines are CastLines of a project's stored options.
func OptionLines(ctx context.Context, tx *sql.Tx, account int64, raw []byte) ([]string, error) {
	var o wire.Options
	if err := json.Unmarshal(raw, &o); err != nil {
		return nil, err
	}
	return CastLines(ctx, tx, account, o.Cast)
}

// Describe names each character with their appearance.
func Describe(characters []characters.Character) []string {
	lines := make([]string, len(characters))
	for i, c := range characters {
		lines[i] = c.Name + ": " + strings.Join(strings.Fields(c.Appearance), " ")
	}
	return lines
}

// CastReferences are the characters' pictures a model takes as references: everyone's first, then
// their second, up to the model's limit, and none on a model that takes none.
func CastReferences(kind string, characters []characters.Character, card capability.Set) []provenance.Reference {
	limit := card.References
	if kind == "video" {
		limit = card.VideoReferences
	}
	var out []provenance.Reference
	for i := range 2 {
		for _, c := range characters {
			if pictures := c.References(); i < len(pictures) && len(out) < limit {
				out = append(out, provenance.Reference{ID: pictures[i], Role: "reference"})
			}
		}
	}
	return out
}
