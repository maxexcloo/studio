package dream

import (
	"context"

	"github.com/maxexcloo/studio/internal/store"
)

// offered is what Dream offers the rest of Studio (domains.Dream).
type offered struct{ s *service }

func (o offered) Brief(ctx context.Context, account int64, chat string) (string, error) {
	return o.s.brief(ctx, account, chat)
}

func (o offered) Origin(ctx context.Context, account int64, item, origin store.Media) []string {
	return o.s.origin(ctx, account, item, origin)
}

func (o offered) Unreviewed(ctx context.Context) (int, error) { return o.s.unreviewed(ctx) }

func (o offered) Discarded(ctx context.Context, account int64, f *store.GalleryFilter) error {
	return o.s.discarded(ctx, account, f)
}
