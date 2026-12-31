package briefing

import (
	"context"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// outside are the tools of the outside MCP servers the chat has on, and the servers that don't answer.
func (s *Service) outside(ctx context.Context, account int64, c wire.Conversation, model radiance.Model) (tools map[string]plugin.Tool, away []string, err error) {
	if len(c.Servers) == 0 || !model.Capabilities.Tools || s.Servers == nil || s.Servers.Tools == nil {
		return nil, nil, nil
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return nil, nil, err
	}
	tools, away, err = s.Servers.Tools(ctx, a, c.Servers)
	if err != nil {
		return nil, nil, err
	}
	return tools, away, nil
}
