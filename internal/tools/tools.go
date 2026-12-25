// Package tools is Studio's own tools, which Chat and MCP offer beside the plugins' tools.
package tools

import (
	"context"
	"fmt"
	"maps"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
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

// PickModel chooses the account's model of a kind (image, video or chat). For image and video it
// takes the tier, or the fastest sensible one: fast, turbo, standard, then quality. An empty
// standard tier falls back to quality and turbo to fast. It also tells whether it switched from a
// default Radiance no longer serves, for the job to say (queue.Switched).
func PickModel(ctx context.Context, s plugin.Services, a store.Account, kind, tier string) (string, bool, error) {
	return services{s}.pickModel(ctx, a, kind, tier)
}

// UnsetModel is the model of a kind PickModel comes to with no default chosen, which Settings names
// beside Automatic.
func UnsetModel(ctx context.Context, s plugin.Services, a store.Account, kind string) (string, error) {
	model, _, err := services{s}.pickFrom(ctx, a, kind, "", "")
	return model, err
}

func invalid(reason string) error { return fmt.Errorf("%w: %s", plugin.ErrToolArguments, reason) }
