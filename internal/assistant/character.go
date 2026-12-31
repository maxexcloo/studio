package assistant

import (
	"context"
	"database/sql"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/wording"
)

// writeCharacter names a character and writes their appearance from the person's words, pictures of
// them or both; with neither it makes someone up. A text model that can't read pictures works from a description of the first.
func (s *Service) writeCharacter(ctx context.Context, a accounts.Account, input Input) (Draft, error) {
	words := strings.TrimSpace(input.Prompt)
	ids := input.ReferenceIDs[:min(capability.MaxReferences, len(input.ReferenceIDs))]
	if len(words) > 4000 {
		return Draft{}, plugin.ErrToolArguments
	}
	writer, err := s.Texts().Ready(ctx, a, input.Model)
	if err != nil {
		return Draft{}, err
	}
	if words == "" && len(ids) == 0 {
		if words, err = s.inventPerson(ctx, a, input); err != nil {
			return Draft{}, err
		}
	}
	known := ideas.Known{Words: words}
	switch {
	case len(ids) == 0:
	case writer.Capabilities.ImageInput:
		if known.Images, err = s.ImageURLs(ctx, a.ID, ids); err != nil {
			return Draft{}, err
		}
		if len(known.Images) == 0 && words == "" {
			return Draft{}, sql.ErrNoRows
		}
	default:
		item, err := s.Store.Items.Media(ctx, a.ID, ids[0])
		if err != nil {
			return Draft{}, err
		}
		if known.Described, err = s.describe(ctx, a, item); err != nil {
			return Draft{}, err
		}
	}
	if known.Taste, err = s.Always(ctx, a.ID, "writing"); err != nil {
		return Draft{}, err
	}
	written, err := known.Write(ctx, a, s.Texts().Asking(ctx, a, input.Model))
	if err != nil {
		return Draft{}, err
	}
	return Draft{Name: written.Name, Text: written.Appearance, by: written.By}, nil
}

// inventPerson chooses someone new for a character (package ideas): for the person's taste, and unlike
// the characters they have and those just offered.
func (s *Service) inventPerson(ctx context.Context, a accounts.Account, input Input) (string, error) {
	brief, err := s.IdeasBrief(ctx, a, "suggestions", "")
	if err != nil {
		return "", err
	}
	have, err := s.Store.Characters.All(ctx, a.ID)
	if err != nil {
		return "", err
	}
	for _, c := range have {
		brief.Beside = append(brief.Beside, c.Appearance)
	}
	brief.Beside = append(brief.Beside, input.Offered...)
	plan, err := s.IdeasBy(ctx, a, input.Model).Choose(ctx, ideas.Someone(brief), 1)
	if err != nil {
		return "", err
	}
	return plan.Ideas[0], nil
}

// Described lists characters by name and appearance for a writer.
func Described(characters []characters.Character) string {
	var b strings.Builder
	for _, c := range characters {
		b.WriteString("- " + c.Name + ": " + wording.Line(c.Appearance, 2000) + "\n")
	}
	return b.String()
}
