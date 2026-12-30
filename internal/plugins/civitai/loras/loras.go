// Package loras brings Civitai's LoRAs into Radiance and the Library: installing a version, runs that wait
// for theirs to install, looking for newer versions, and what Civitai says of each file already there.
package loras

import (
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
)

// Service installs LoRAs and keeps up with them.
type Service struct {
	plugin.Services
	site   *site.Service
	browse *browse.Service
	// goTask runs work that outlives its request, which the plugin waits for as Studio stops.
	goTask   func(func())
	checking atomic.Bool
	// runAdded wakes the task that queues waiting runs.
	runAdded chan struct{}
}

func New(deps plugin.Services, site *site.Service, browse *browse.Service, goTask func(func())) *Service {
	return &Service{Services: deps, site: site, browse: browse, goTask: goTask, runAdded: make(chan struct{}, 1)}
}
