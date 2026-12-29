package assistant

import (
	"context"
	"database/sql"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// writeCharacter names a character and writes their appearance from the person's words, pictures of
// them or both. A text model that can't read pictures works from a description of the first.
func (s *Service) writeCharacter(ctx context.Context, a store.Account, input AssistantInput) (AssistantDraft, error) {
	words := strings.TrimSpace(input.Prompt)
	ids := input.ReferenceIDs[:min(queue.MaxReferences, len(input.ReferenceIDs))]
	if words == "" && len(ids) == 0 || len(words) > 4000 {
		return AssistantDraft{}, plugin.ErrToolArguments
	}
	writer, err := s.assistantModel(ctx, a, input.Model)
	if err != nil {
		return AssistantDraft{}, err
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
			return AssistantDraft{}, err
		}
		if len(images) == 0 && words == "" {
			return AssistantDraft{}, sql.ErrNoRows
		}
		if len(images) > 0 {
			text = append(text, "Pictures of them are attached.")
		}
	default:
		item, err := s.Store.Media(ctx, a.ID, ids[0])
		if err != nil {
			return AssistantDraft{}, err
		}
		description, err := s.describe(ctx, a, item)
		if err != nil {
			return AssistantDraft{}, err
		}
		text = append(text, "A picture of them: "+description)
	}
	instruction, never := prompts.WriteCharacter, []string(nil)
	if s.Enabled("taste") && s.Taste != nil && s.Taste.Steering != nil {
		steering, err := s.Taste.Steering(ctx, a.ID, "writing")
		if err != nil {
			return AssistantDraft{}, err
		}
		never = steering.Allowing(text...).Phrases()
		instruction = prompts.Lines(instruction, prompts.Never(never))
	}
	messages := Written(a, instruction, strings.Join(text, "\n"))
	messages[1].Images = images
	var draft AssistantDraft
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
		return AssistantDraft{}, err
	}
	return draft, nil
}

// Described lists characters by name and appearance for a writer.
func Described(characters []store.Character) string {
	var b strings.Builder
	for _, c := range characters {
		b.WriteString("- " + c.Name + ": " + radiance.Line(c.Appearance, 2000) + "\n")
	}
	return b.String()
}
