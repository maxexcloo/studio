package writer

import (
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Next is two to four short messages the person might send next under a chat's newest reply, from what
// they asked for, the tools it called, where the chat has got to and the titles of what it made.
func (s *Service) Next(ctx context.Context, a accounts.Account, c wire.Conversation, request, reply string, tools, origin, made []string, h choosing.Hold) ([]string, error) {
	steering, unwanted, err := s.Writing(ctx, a.ID, "suggestions", append([]string{request}, origin...)...)
	if err != nil {
		slog.Warn("Read taste to suggest next messages", "conversation", c.ID, "error", err)
	}
	return suggesting.Writer{Texts: s.Texts(), Account: a, Model: c.Model}.Messages(ctx,
		suggesting.Chat{Request: request, Reply: reply, Tools: tools, Origin: origin, Made: made, Steering: steering, Unwanted: unwanted}, h)
}
