package learn

import (
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
)

// Service reads what an account's verdicts taught Dream. It keeps no state of its own, so each part that needs one makes one.
type Service struct {
	*core.Service
}

func New(c *core.Service) *Service {
	return &Service{Service: c}
}
