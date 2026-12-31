package briefing

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// outside are the tools of the outside MCP servers the chat has on, and what the model is told of
// them. A server that doesn't answer is named, so the model says so rather than guessing.
func (s *Service) outside(ctx context.Context, account int64, c wire.Conversation, model radiance.Model) (map[string]plugin.Tool, string, error) {
	if len(c.Servers) == 0 || !model.Capabilities.Tools || s.Servers == nil || s.Servers.Tools == nil {
		return nil, "", nil
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return nil, "", err
	}
	tools, away, err := s.Servers.Tools(ctx, a, c.Servers)
	if err != nil {
		return nil, "", err
	}
	note := ""
	if len(tools) > 0 {
		note = " The person connected their own services to this chat, whose tools have two underscores in their names: use them for requests beyond pictures and video, answered as a general assistant would, and change or send something through them only when asked to."
	}
	if len(away) > 0 {
		note += " These connected services aren't answering now; say so when a request needs one: " + strings.Join(away, ", ") + "."
	}
	return tools, note, nil
}
