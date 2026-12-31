package writer

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// writerModel is the model that writes a chat's prompts: the one the chat is on, which goes before
// every default. The ctx returned keeps it even while it isn't loaded.
func (s *Service) writerModel(ctx context.Context, a accounts.Account, conversationModel string) (context.Context, string) {
	return choosing.Kept(choosing.WithAccount(ctx, a)), conversationModel
}
