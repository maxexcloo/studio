package cloud

import (
	"context"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// gatewayModels keeps a gateway's model IDs. The first request waits for the list; later ones get
// the kept list at once, which refreshes in the background once it is a minute old.
type gatewayModels struct {
	client     *remote.Client
	mu         sync.Mutex
	ids        []string
	at         time.Time
	refreshing bool
}

func (m *gatewayModels) list(ctx context.Context) ([]string, error) {
	m.mu.Lock()
	if m.at.IsZero() {
		m.mu.Unlock()
		return m.fetch(ctx)
	}
	ids := m.ids
	if time.Since(m.at) >= time.Minute && !m.refreshing {
		m.refreshing = true
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
			defer cancel()
			// A failed refresh keeps the old list and tries again on the next request.
			_, _ = m.fetch(ctx)
		}()
	}
	m.mu.Unlock()
	return ids, nil
}

func (m *gatewayModels) fetch(ctx context.Context) ([]string, error) {
	var result struct{ Data []struct{ ID string } }
	err := m.client.JSON(ctx, "GET", "/v1/models", nil, &result)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refreshing = false
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(result.Data))
	for _, model := range result.Data {
		ids = append(ids, model.ID)
	}
	m.ids, m.at = ids, time.Now()
	return ids, nil
}
