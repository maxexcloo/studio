package taste

import (
	"context"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

var refreshing = events.Of[struct{}]("taste.refreshing")

// refresh reads what an account's ratings and creations teach again, as they count by their age too.
func (s *service) refresh(_ context.Context, a store.Account, _ plugin.None) (plugin.None, error) {
	s.stale(a.ID)
	refreshing.Publish(s.Publish, a.ID, struct{}{})
	return plugin.None{}, nil
}
