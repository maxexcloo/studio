package generate

import (
	"sync"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/quality"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
)

// Service drafts cards and makes their jobs. It keeps no state of its own, so each part that needs one makes one.
type Service struct {
	*core.Service
	learn   *learn.Service
	quality *quality.Service
	writer  *writer.Service
	// looking holds the saved cards a vision model is yet to look at.
	looking sync.Map
}

func New(c *core.Service) *Service {
	return &Service{Service: c, learn: learn.New(c), quality: quality.New(c), writer: writer.New(c)}
}
