// Package browse is what Civitai lists, as an account may see it: models and their versions, images and
// videos and how each was made, comments, creators, the models an item used and the places a person saved to
// come back to. It is the tool that looks at pictures too. It changes nothing on Civitai.
package browse

import (
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
)

// Service browses Civitai.
type Service struct {
	plugin.Services
	site *site.Service
	// mediaBases is the base models the media listing takes, once it has refused one.
	mediaBases atomic.Pointer[[]string]
}

func New(deps plugin.Services, site *site.Service) *Service {
	return &Service{Services: deps, site: site}
}
