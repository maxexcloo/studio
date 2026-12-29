package proposals

import (
	"sync"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
)

// Service drafts and decides suggestions. It keeps state, so Dream makes only one.
type Service struct {
	*core.Service
	projects *projects.Service
	writer   *writer.Service
	// batching holds the accounts whose proposal batch is running, so Suggest Now and the worker
	// never run one at once.
	batching sync.Map
}

func New(c *core.Service) *Service {
	return &Service{Service: c, projects: projects.New(c), writer: writer.New(c)}
}
