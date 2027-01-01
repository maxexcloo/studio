package briefing

import (
	"context"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/conversing"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

// chatTaste is a chat's steering and what is drawn of their likes for this reply (conversing.Drawn). on is whether
// the person has their taste on for Chats, without which only their rules hold.
func (s *Service) chatTaste(ctx context.Context, account int64) (steering, liked string, on bool, err error) {
	steering, err = s.TasteOf(ctx, account, "chats", func(all taste.Steering) taste.Steering {
		on = all.On
		all, liked = conversing.Drawn(all, assistant.Seeded(), assistant.SampledTaste)
		return all
	})
	return steering, conversing.Leaning(liked, steering), on, err
}
