package library

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"library_lookup": {
			Description: "Search Studio Library guides, styles, templates, models, adapters, people or presets.",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"kind":{"type":"string"},"query":{"type":"string"}},"required":["kind"]}`),
			Call: func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
				var args struct{ Kind, Query string }
				if json.Unmarshal(raw, &args) != nil || len(args.Query) > 512 {
					return nil, plugin.ErrToolArguments
				}
				owner, ok := scope(args.Kind, a)
				if !ok {
					return nil, store.ErrForbidden
				}
				return entries(ctx, l.Store, owner, args.Kind, args.Query, "", a, 20)
			},
		},
	}
}
