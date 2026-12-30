// Package saves is what a person keeps of Civitai in Studio: the models, images and videos they like, the
// lists they sort them into, and those they import into the gallery.
package saves

import (
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
)

// Service keeps likes, lists and imports.
type Service struct {
	plugin.Services
	site   *site.Service
	browse *browse.Service
}

func New(deps plugin.Services, site *site.Service, browse *browse.Service) *Service {
	return &Service{Services: deps, site: site, browse: browse}
}
