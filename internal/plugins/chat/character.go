package chat

import (
	"context"
	"database/sql"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var characterInstruction = prompts.Lines(`Write a character: a person kept the same across many pictures, from the words given, the pictures of them, or both. Where they disagree the words win.`,
	`"appearance" is one plain line of 30 to 70 words that starts every prompt they appear in, such as "a tall woman in her thirties with short silver hair, green eyes and a freckled nose, wearing a navy wool peacoat". Name in this order only what stays true in any picture: the age they look, build, skin, face, eyes, hair, any lasting marks, then their usual clothing and accessories. Leave out pose, expression, setting, light, camera and style. Be concrete, and fill in what the words and pictures leave open.`,
	`State the age they look plainly, never older or younger than the words and pictures show.`,
	`"name" is the name the words give, else a fitting invented first name. Never guess who a real person is.`,
	prompts.Data("the words and any description of a picture"), prompts.JSON(`{"name": "<name>", "appearance": "<appearance>"}`))

// writeCharacter names a character and writes their appearance from the person's words, pictures of
// them or both. A text model that can't read pictures works from a description of the first.
func (s *service) writeCharacter(ctx context.Context, a store.Account, input assistantInput) (assistantDraft, error) {
	words := strings.TrimSpace(input.Prompt)
	ids := input.ReferenceIDs[:min(queue.MaxReferences, len(input.ReferenceIDs))]
	if words == "" && len(ids) == 0 || len(words) > 4000 {
		return assistantDraft{}, plugin.ErrToolArguments
	}
	writer, err := s.assistantModel(ctx, a, input.Model)
	if err != nil {
		return assistantDraft{}, err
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
			return assistantDraft{}, err
		}
		if len(images) == 0 && words == "" {
			return assistantDraft{}, sql.ErrNoRows
		}
		if len(images) > 0 {
			text = append(text, "Pictures of them are attached.")
		}
	default:
		item, err := s.Store.Media(ctx, a.ID, ids[0])
		if err != nil {
			return assistantDraft{}, err
		}
		description, err := s.describe(ctx, a, item)
		if err != nil {
			return assistantDraft{}, err
		}
		text = append(text, "A picture of them: "+description)
	}
	instruction := characterInstruction
	if s.Enabled("taste") && s.Taste != nil && s.Taste.Steering != nil {
		steering, err := s.Taste.Steering(ctx, a.ID, "writing")
		if err != nil {
			return assistantDraft{}, err
		}
		instruction = prompts.Lines(instruction, prompts.Never(steering.Phrases()))
	}
	messages := written(a, instruction, strings.Join(text, "\n"))
	messages[1].Images = images
	var draft assistantDraft
	_, err = writeAs(ctx, s, a, input.Model, messages, func(reply *struct{ Name, Appearance string }) string {
		draft.Name, draft.Text = radiance.Line(reply.Name, 80), radiance.Line(reply.Appearance, 1000)
		if draft.Text == "" {
			return `Your reply had no "appearance".`
		}
		return ""
	})
	if err != nil {
		return assistantDraft{}, err
	}
	return draft, nil
}
