package conversations

import (
	"context"
	"database/sql"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/taste"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// offering is offerable for one conversation.
func (s *Service) offering(ctx context.Context, account int64, c wire.Conversation) wire.Conversation {
	list := []wire.Conversation{c}
	s.offerable(ctx, account, list)
	return list[0]
}

// offerable leaves out of each conversation's next messages those that name what the account's Taste never
// includes, which may have been marked since they were written: sent, they count as the person's own words.
// What the person has said in the chat stands. Those that can't be checked aren't offered.
func (s *Service) offerable(ctx context.Context, account int64, list []wire.Conversation) {
	if !slices.ContainsFunc(list, func(c wire.Conversation) bool { return len(c.Next) > 0 }) {
		return
	}
	steering, err := s.Always(ctx, account, "")
	if err != nil {
		slog.Warn("Read taste to offer next messages", "error", err)
	}
	for i, c := range list {
		names := func(never []string) func(string) bool {
			return func(line string) bool { return taste.Unwanted(line, never) != "" }
		}
		if err == nil && !slices.ContainsFunc(c.Next, names(steering.Phrases())) {
			continue
		}
		// Only a chat with such a message has its own words read.
		own, unread := s.said(ctx, account, c)
		if err != nil || unread != nil {
			if unread != nil {
				slog.Warn("Read a chat to offer its next messages", "conversation", c.ID, "error", unread)
			}
			list[i].Next = nil
			continue
		}
		list[i].Next = slices.DeleteFunc(slices.Clone(c.Next), names(steering.Allowing(own...).Phrases()))
	}
}

// said are the person's own words in a chat: its title and instructions, whom it keeps and what they asked.
func (s *Service) said(ctx context.Context, account int64, c wire.Conversation) ([]string, error) {
	kept, err := s.keptIn(ctx, account, c)
	if err != nil {
		return nil, err
	}
	own := []string{c.Title, c.Instructions, assistant.Described(kept)}
	return own, s.Store.Read(ctx, func(tx *sql.Tx) error {
		led, err := LedTo(ctx, tx, account, c.ID, 0, 0)
		for _, m := range led.Asked {
			own = append(own, m.Content)
		}
		return err
	})
}
