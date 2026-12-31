package writer

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/naming"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Title is a title for a conversation, from what the person first asked and the reply to it.
func (s *Service) Title(ctx context.Context, a accounts.Account, c wire.Conversation, first, reply string, h choosing.Hold) (string, error) {
	ctx = asking.WithUncensored(s.WriteFor(radiance.WithBackground(ctx), a), a.Access.Features["uncensoredModels"])
	return naming.Namer{Texts: s.Texts(), Account: a}.Chat(ctx, c.Model, first, reply, h)
}

// RunName is a title and notes for a run, from the person's request and its call's prompts.
func (s *Service) RunName(ctx context.Context, a accounts.Account, c wire.Conversation, request string, called []string) (title, notes string, err error) {
	ctx = asking.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	return naming.Namer{Texts: s.Texts(), Account: a}.Run(ctx, c.Model, request, called)
}
