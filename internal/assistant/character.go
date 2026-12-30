package assistant

import (
	"context"
	"database/sql"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
)

// writeCharacter names a character and writes their appearance from the person's words, pictures of
// them or both; with neither it makes someone up. A text model that can't read pictures works from a description of the first.
func (s *Service) writeCharacter(ctx context.Context, a accounts.Account, input Input) (Draft, error) {
	words := strings.TrimSpace(input.Prompt)
	ids := input.ReferenceIDs[:min(capability.MaxReferences, len(input.ReferenceIDs))]
	if len(words) > 4000 {
		return Draft{}, plugin.ErrToolArguments
	}
	writer, err := s.assistantModel(ctx, a, input.Model)
	if err != nil {
		return Draft{}, err
	}
	if words == "" && len(ids) == 0 {
		if words, err = s.inventPerson(ctx, a, input); err != nil {
			return Draft{}, err
		}
	}
	var text []string
	if words != "" {
		text = append(text, "Words: "+words)
	}
	var images []string
	switch {
	case len(ids) == 0:
	case writer.Capabilities.ImageInput:
		if images, err = s.ImageURLs(ctx, a.ID, ids); err != nil {
			return Draft{}, err
		}
		if len(images) == 0 && words == "" {
			return Draft{}, sql.ErrNoRows
		}
		if len(images) > 0 {
			text = append(text, "Pictures of them are attached.")
		}
	default:
		item, err := s.Store.Items.Media(ctx, a.ID, ids[0])
		if err != nil {
			return Draft{}, err
		}
		description, err := s.describe(ctx, a, item)
		if err != nil {
			return Draft{}, err
		}
		text = append(text, "A picture of them: "+description)
	}
	instruction, never := prompts.WriteCharacter, []string(nil)
	if s.On("taste") {
		steering, err := s.Taste().Steering(ctx, a.ID, "writing")
		if err != nil {
			return Draft{}, err
		}
		never = steering.Allowing(text...).Phrases()
		instruction = prompts.Lines(instruction, prompts.Never(never))
	}
	messages := Written(a, instruction, strings.Join(text, "\n"))
	messages[1].Images = images
	var draft Draft
	_, err = WriteAs(ctx, s, a, input.Model, messages, func(reply *struct{ Name, Appearance string }) string {
		draft.Name, draft.Text = radiance.Line(reply.Name, 80), radiance.Line(reply.Appearance, 1000)
		if draft.Text == "" {
			return `Your reply had no "appearance".`
		}
		// Pictures of them show what they show.
		if len(images) > 0 {
			return ""
		}
		return taste.Unwanted(draft.Text, never)
	})
	if err != nil {
		return Draft{}, err
	}
	return draft, nil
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
	// Pictures are no measure of who a new person should be.
	brief.Recent = nil
	brief.Goal = "Each idea is one adult to be a character in many pictures: who they seem to be, their age, background, build, face and hair, and what they usually wear. Leave out what they are doing and where. Make them as unlike one another as real people are."
	plan, err := s.IdeasBy(ctx, a, input.Model).Choose(ctx, brief, 1)
	if err != nil {
		return "", err
	}
	return plan.Ideas[0], nil
}

// Described lists characters by name and appearance for a writer.
func Described(characters []characters.Character) string {
	var b strings.Builder
	for _, c := range characters {
		b.WriteString("- " + c.Name + ": " + radiance.Line(c.Appearance, 2000) + "\n")
	}
	return b.String()
}
