// Package tools is Studio's own tools, which Chat and MCP offer beside the plugins' tools.
package tools

import (
	"fmt"
	"maps"

	"github.com/maxexcloo/studio/internal/plugin"
)

type services struct{ plugin.Services }

func (s services) enabled(id string) bool { return s.Enabled != nil && s.Enabled(id) }

// Studio is every core tool, built on the services plugins receive.
func Studio(s plugin.Services) map[string]plugin.Tool {
	core := services{s}
	tools := map[string]plugin.Tool{}
	for _, group := range []map[string]plugin.Tool{core.generationTools(), core.galleryTools(), core.queueTools(), core.accountTools(), core.adminTools()} {
		maps.Copy(tools, group)
	}
	return tools
}

func invalid(reason string) error { return fmt.Errorf("%w: %s", plugin.ErrToolArguments, reason) }
