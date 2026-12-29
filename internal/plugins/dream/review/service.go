package review

import (
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
)

// Service decides cards. It keeps no state of its own, so each part that needs one makes one.
type Service struct {
	*core.Service
	deck *deck.Service
}

func New(c *core.Service) *Service {
	return &Service{Service: c, deck: deck.New(c)}
}
