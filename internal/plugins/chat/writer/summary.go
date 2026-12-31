package writer

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/conversing"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// Summary is the rolling summary with the messages a turn leaves out, from start back, folded in.
func (s *Service) Summary(ctx context.Context, account int64, c wire.Conversation, thread []conversing.Message, start int, sofar wire.Summary) (wire.Summary, error) {
	gist, err := s.summariser(ctx, account, c).Ahead(ctx, thread, start, conversing.Gist(sofar))
	return wire.Summary(gist), err
}

// Whole summarises all of a conversation for a new one to carry it on, from the rolling summary where it
// has one.
func (s *Service) Whole(ctx context.Context, account int64, c wire.Conversation, thread []conversing.Message, sofar wire.Summary) (string, error) {
	return s.summariser(ctx, account, c).Whole(ctx, thread, conversing.Gist(sofar))
}

func (s *Service) summariser(ctx context.Context, account int64, c wire.Conversation) conversing.Summariser {
	// One that can't be read leaves the summary to the chat's own model.
	a, _ := s.Store.Accounts.EnabledAccount(ctx, account)
	return conversing.Summariser{Texts: s.Texts(), Account: a, Model: c.Model}
}
