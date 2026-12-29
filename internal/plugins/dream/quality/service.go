package quality

import (
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/review"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
)

// Service checks what Dream made. It keeps no state of its own, so each part that needs one makes one.
type Service struct {
	*core.Service
	learn  *learn.Service
	review *review.Service
	writer *writer.Service
}

func New(c *core.Service) *Service {
	return &Service{Service: c, learn: learn.New(c), review: review.New(c), writer: writer.New(c)}
}
