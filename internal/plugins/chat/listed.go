package chat

import (
	"context"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) listTools(_ context.Context, a store.Account, _ plugin.None) (map[string]wire.ListedTool, error) {
	out := map[string]wire.ListedTool{}
	for name, tool := range s.Tools {
		if !allowedTool(name, tool, a) {
			continue
		}
		schema := tool.Schema(a.Role == store.Administrator)
		out[name] = wire.ListedTool{ToolDefinition: radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}, Title: tool.Title, Rerun: rerunnable[name]}
	}
	return out, nil
}
