package chat

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// maxServers bounds how many outside MCP servers one chat may call.
const maxServers = 50

// outside are the tools of the outside MCP servers the chat has on, and what the model is told of
// them. A server that doesn't answer is named, so the model says so rather than guessing.
func (s *service) outside(ctx context.Context, account int64, c Conversation, model radiance.Model) (map[string]plugin.Tool, string, error) {
	if len(c.Servers) == 0 || !model.Capabilities.Tools || s.Servers == nil || s.Servers.Tools == nil {
		return nil, "", nil
	}
	a, err := s.Store.EnabledAccount(ctx, account)
	if err != nil {
		return nil, "", err
	}
	tools, away, err := s.Servers.Tools(ctx, a, c.Servers)
	if err != nil {
		return nil, "", err
	}
	note := ""
	if len(tools) > 0 {
		note = " The person also connected their own services to this chat: tools with two underscores in their name, such as home_assistant__turn_on, belong to them. " +
			"Use them for requests beyond pictures and video, and answer such requests as a general assistant would. Change or send something through them only when the person asks for that. "
	}
	if len(away) > 0 {
		note += " These connected services aren't answering now; say so when a request needs one: " + strings.Join(away, ", ") + ". "
	}
	return tools, note, nil
}
