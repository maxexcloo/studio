package dream

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

type idle struct{}

func (idle) Run(context.Context, store.Job, *queue.Reporter) error { return nil }
func (idle) Cancel(context.Context, store.Job) error               { return nil }

// A model without a Library size takes its card's, so Dream varies its shape and remasters onto it.
func TestShapesFallBackToTheCardsSize(t *testing.T) {
	ctx := t.Context()
	db, a := dreamStore(t)
	s := service{Store: db, Taste: tasted(db, nil), Queue: queue.New(ctx, db, nil, nil, map[string]queue.Provider{"image": idle{}})}
	model := radiancefake.ImageModel
	shapes := s.shapes(ctx, a, "image", store.ProviderRadiance, []string{model}, map[string]queue.Capabilities{model: {Kind: "image", DefaultSize: "1536x1024"}})
	if got := shapes[model]; got.width != 1536 || got.height != 1024 {
		t.Fatalf("shape %+v, want the card's 1536x1024", got)
	}
}
