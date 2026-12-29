package projects

import (
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
)

// Service reads and changes the account's projects. It keeps no state of its own, so each part that needs one makes one.
type Service struct {
	*core.Service
}

func New(c *core.Service) *Service {
	return &Service{Service: c}
}
