package civitai

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// errBusy reports that Civitai asked Studio to slow down, so every request waits out the pause.
var errBusy = errors.New("Civitai is limiting requests; try again shortly")

// answers shares Civitai's replies between accounts for five minutes. A reply's request names
// every filter, including the rating levels, so a cached answer never crosses access rules.
type answers struct {
	mu      sync.Mutex
	entries map[string]answer
	paused  time.Time
}

type answer struct {
	body  json.RawMessage
	until time.Time
}

func (s *service) get(ctx context.Context, path string, out any) error {
	s.cache.mu.Lock()
	cached, ok := s.cache.entries[path]
	paused := time.Now().Before(s.cache.paused)
	s.cache.mu.Unlock()
	if ok && time.Now().Before(cached.until) {
		return json.Unmarshal(cached.body, out)
	}
	if paused {
		return errBusy
	}
	var body json.RawMessage
	err := s.client.JSON(ctx, "GET", path, nil, &body)
	var upstream *remote.Error
	if errors.As(err, &upstream) && upstream.Status == 429 {
		s.cache.mu.Lock()
		s.cache.paused = time.Now().Add(30 * time.Second)
		s.cache.mu.Unlock()
		return errBusy
	}
	if err != nil {
		return err
	}
	s.cache.mu.Lock()
	if len(s.cache.entries) >= 512 {
		clear(s.cache.entries)
	}
	s.cache.entries[path] = answer{body, time.Now().Add(5 * time.Minute)}
	s.cache.mu.Unlock()
	return json.Unmarshal(body, out)
}
