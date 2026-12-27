// Package plugins lists the plugins compiled into Studio.
package plugins

import (
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/plugins/storyboard"
	"github.com/maxexcloo/studio/internal/plugins/taste"
)

// All are the plugins by ID.
var All = map[string]plugin.Plugin{
	"chat": chat.Plugin{}, "civitai": civitai.Plugin{}, "cloud": cloud.Plugin{}, "compare": compare.Plugin{}, "dream": dream.Plugin{},
	"mcp": mcp.Plugin{}, "push": push.Plugin{}, "reddit": reddit.Plugin{}, "shares": shares.Plugin{}, "storyboard": storyboard.Plugin{}, "taste": taste.Plugin{},
}
