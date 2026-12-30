// Package account is a person's own Civitai account: connecting it with their key, and all Studio writes to
// it. Today that is keeping their lists and its collections in line.
package account

import (
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
)

// Service connects accounts and syncs them.
type Service struct {
	plugin.Services
	site *site.Service
	// goTask runs work that outlives its request, which the plugin waits for as Studio stops.
	goTask func(func())
	// syncing holds the accounts whose lists are syncing with Civitai now.
	syncing sync.Map
}

func New(deps plugin.Services, site *site.Service, goTask func(func())) *Service {
	return &Service{Services: deps, site: site, goTask: goTask}
}
