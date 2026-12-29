package dream

import (
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/proposals"
	"github.com/maxexcloo/studio/internal/plugins/dream/quality"
	"github.com/maxexcloo/studio/internal/plugins/dream/review"
	"github.com/maxexcloo/studio/internal/plugins/dream/worker"
)

// service is Dream's parts, which its routes, tools and tasks call. Each imports only those before it:
// wire, core, learn, requests, projects, writer, proposals, deck, review, quality, generate and worker.
type service struct {
	*core.Service
	projects  *projects.Service
	proposals *proposals.Service
	deck      *deck.Service
	review    *review.Service
	quality   *quality.Service
	worker    *worker.Service
}

func newService(c *core.Service) *service {
	return &service{Service: c, projects: projects.New(c), proposals: proposals.New(c), deck: deck.New(c),
		review: review.New(c), quality: quality.New(c), worker: worker.New(c)}
}
