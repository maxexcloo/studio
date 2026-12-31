package assistant

import (
	"context"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var ErrReply = asking.ErrUnusable

func Written(a accounts.Account, instruction, text string) []radiance.ChatMessage {
	return []radiance.ChatMessage{{Role: "system", Content: instruction + "\n" + prompts.Lines(prompts.Content(a.Access.Features["uncensoredModels"]), prompts.AmericanEnglish)}, {Role: "user", Content: text}}
}

// Generation returns what Studio can send to a Radiance generation model the account may use.
func (s *Service) Generation(ctx context.Context, models []radiance.Model, id string) (capability.Set, error) {
	c, ok, err := modelrecords.Generation(ctx, s.Store, s.Cloud, models, id)
	if err == nil && !ok {
		err = ErrGeneration
	}
	return c, err
}

// away says the call's assistant model is the away one, which preloads may load and write with.
func (s *Service) away(ctx context.Context) bool {
	_, away := s.Assistant.For(ctx)
	return away
}
