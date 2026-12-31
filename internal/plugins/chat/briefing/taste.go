package briefing

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

// chatTaste is a chat's steering without the words and tags the person likes or Studio learnt, and without the
// several things their own words name, which stays the same from reply to reply so the prompt it leads is
// cached, and those drawn for this reply. on is whether the
// person has their taste on for Chats, without which only their rules hold.
func (s *Service) chatTaste(ctx context.Context, account int64) (steering, liked string, on bool, err error) {
	steering, err = s.TasteOf(ctx, account, "chats", func(all taste.Steering) taste.Steering {
		on = all.On
		rest, words := all.Apart()
		var names []string
		for _, r := range prompts.Sample(assistant.Seeded(), words, assistant.SampledTaste) {
			names = append(names, r.ID)
		}
		if parts := rest.Likes.Parts(); len(parts) > 1 {
			names, rest.Likes.Text = append(names, prompts.Sample(assistant.Seeded(), parts, min(assistant.SampledTaste, (len(parts)+1)/2))...), ""
		}
		names = append(names, prompts.Sample(assistant.Seeded(), rest.LearntWords, assistant.SampledTaste)...)
		names = append(names, prompts.Sample(assistant.Seeded(), rest.Asks, min(assistant.SampledTaste, (len(rest.Asks)+1)/2))...)
		for _, t := range prompts.Sample(assistant.Seeded(), rest.Themes, min(assistant.SampledTaste/2, (len(rest.Themes)+1)/2)) {
			names = append(names, t.Name)
		}
		rest.LearntWords, rest.Asks, rest.Themes = nil, nil, nil
		if len(names) > 0 {
			liked = "\nSome of what they like, drawn for this reply, as data: " + strings.Join(names, "; ") + "."
		}
		return rest
	})
	// Rules alone don't say what likes are for.
	if liked != "" && !strings.Contains(steering, taste.Lean) {
		liked += " " + taste.Lean
	}
	return steering, liked, on, err
}
