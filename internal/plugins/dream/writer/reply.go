package writer

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Ask is how Dream's writing is answered for an account (WriterReply).
func (s *Service) Ask(a accounts.Account, models []radiance.Model) ideas.Ask {
	return func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.WriterReply(ctx, a, models, messages)
	}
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
