package writer

import (
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
)

// Service writes prompts with Dream's text model. It keeps no state of its own, so each part that needs one makes one.
type Service struct {
	*core.Service
}

func New(c *core.Service) *Service {
	return &Service{Service: c}
}
