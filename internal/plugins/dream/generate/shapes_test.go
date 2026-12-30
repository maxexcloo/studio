package generate

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type idle struct{}

func (idle) Run(context.Context, jobs.Job, *queue.Reporter) error { return nil }
func (idle) Cancel(context.Context, jobs.Job) error               { return nil }

// A model without a Library size takes its card's, so Dream varies its shape and remasters onto it.
func TestShapesFallBackToTheCardsSize(t *testing.T) {
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Queue: queue.New(ctx, db, nil, nil, map[string]queue.Provider{"image": idle{}})})
	model := radiancefake.ImageModel
	shapes := s.Shapes(ctx, a, "image", provenance.ProviderRadiance, []string{model}, map[string]capability.Set{model: {Kind: "image", DefaultSize: "1536x1024"}})
	if got := shapes[model]; got.Width != 1536 || got.Height != 1024 {
		t.Fatalf("shape %+v, want the card's 1536x1024", got)
	}
}
