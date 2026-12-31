package writer

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// write has Dream's writer answer messages in a JSON object, read into T and checked by check
// (asking.Write).
func write[T any](ctx context.Context, s *Service, a accounts.Account, models []radiance.Model, messages []radiance.ChatMessage, check func(*T) string) (T, error) {
	return asking.Write(asking.WithJob(ctx, "dream"), messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.WriterReply(ctx, a, models, messages)
	}, check)
}

// WriterReply answers with Dream's text model, the same whether or not anyone is here: Studio's
// Background Text, as its uncensored version for an account that prefers those, else its Text, else a
// chat model open on Radiance, each giving way to the next while it is out. It is choosing.ErrNoModel
// without any.
func (s *Service) WriterReply(ctx context.Context, a accounts.Account, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	return s.Assistant.Answer(s.Writing(ctx, a), s.Radiance, choosing.Listed(models), messages, false)
}

// Writing is ctx for Dream's own writing for an account.
func (s *Service) Writing(ctx context.Context, a accounts.Account) context.Context {
	ctx = s.WriteFor(choosing.WithSteadyModel(radiance.WithBackground(ctx)), a)
	return asking.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
}
