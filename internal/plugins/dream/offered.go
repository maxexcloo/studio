package dream

import (
	"context"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// offered is what Dream offers the rest of Studio (domains.Dream).
type offered struct{ s *service }

func (o offered) Brief(ctx context.Context, account int64, chat string) (string, error) {
	return o.s.projects.Brief(ctx, account, chat)
}

func (o offered) Origin(ctx context.Context, account int64, item, origin items.Media) []string {
	return o.s.projects.Origin(ctx, account, item, origin)
}

func (o offered) Unreviewed(ctx context.Context) (int, error) { return o.s.quality.Unreviewed(ctx) }

func (o offered) Discarded(ctx context.Context, account int64, f *listing.GalleryFilter) error {
	return o.s.deck.Discarded(ctx, account, f)
}
