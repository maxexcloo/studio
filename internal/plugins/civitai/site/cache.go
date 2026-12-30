package site

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/maxexcloo/studio/internal/remote"
)

// ErrBusy reports that Civitai asked Studio to slow down, so every request waits out the pause.
var ErrBusy = errors.New("Civitai is limiting requests; try again shortly")

// Background marks the requests of Studio's own LoRA checks: Civitai limiting those ends the check
// without pausing anyone's browsing.
type Background struct{}

// answers shares Civitai's replies between accounts for five minutes. A reply's request names
// every filter, including the rating levels, so a cached answer never crosses access rules.
type answers struct {
	mu      sync.Mutex
	entries map[string]answer
	// size is what entries hold in bytes, cleared together past maxAnswers: a page runs to megabytes.
	size   int
	paused time.Time
	// flight asks Civitai once for a request several accounts make at the same time.
	flight singleflight.Group
}

const maxAnswers = 64 << 20

type answer struct {
	body  json.RawMessage
	until time.Time
}

func (s *Service) Get(ctx context.Context, path string, out any) error {
	if body, ok := s.cache.read(path); ok {
		return json.Unmarshal(body, out)
	}
	s.cache.mu.Lock()
	paused := time.Now().Before(s.cache.paused)
	s.cache.mu.Unlock()
	if paused {
		return ErrBusy
	}
	reply, err, _ := s.cache.flight.Do(path, func() (any, error) {
		var body json.RawMessage
		// The reply is shared, so one caller leaving doesn't fail the rest; the client's timeout bounds it.
		err := s.Client.JSON(context.WithoutCancel(ctx), "GET", path, nil, &body)
		if err == nil {
			s.cache.keep(path, body)
		}
		return body, err
	})
	if upstream, ok := errors.AsType[*remote.Error](err); ok && upstream.Status == 429 {
		if ctx.Value(Background{}) == nil {
			s.cache.mu.Lock()
			s.cache.paused = time.Now().Add(min(cmp.Or(upstream.RetryAfter, 30*time.Second), 10*time.Minute))
			s.cache.mu.Unlock()
		}
		return ErrBusy
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(reply.(json.RawMessage), out)
}

func (c *answers) read(key string) (json.RawMessage, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	cached, ok := c.entries[key]
	return cached.body, ok && time.Now().Before(cached.until)
}

func (c *answers) keep(key string, body json.RawMessage) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.size+len(body) > maxAnswers {
		clear(c.entries)
		c.size = 0
	}
	c.size += len(body) - len(c.entries[key].body)
	c.entries[key] = answer{body, time.Now().Add(5 * time.Minute)}
}

// GetByIDs reads records of a listing by ID, a batch a request, in the order asked. Each record is
// cached on its own, so saving one more asks Civitai only for that one; those it no longer lists
// are left out.
func (s *Service) GetByIDs(ctx context.Context, listing string, query url.Values, ids []string) ([]json.RawMessage, error) {
	prefix := listing + "?" + query.Encode() + "#"
	found, missing := map[string]json.RawMessage{}, []string{}
	for _, id := range ids {
		if body, ok := s.cache.read(prefix + id); ok {
			found[id] = body
		} else {
			missing = append(missing, id)
		}
	}
	for batch := range slices.Chunk(missing, idsBatch) {
		var list struct{ Items []json.RawMessage }
		path := listing + "?ids=" + strings.Join(batch, ",") + "&limit=" + strconv.Itoa(len(batch)) + "&" + query.Encode()
		if err := s.Get(ctx, path, &list); err != nil && !NotFound(err) {
			return nil, err
		}
		for _, id := range batch {
			found[id] = json.RawMessage("null")
		}
		for _, item := range list.Items {
			var record struct{ ID json.Number }
			if json.Unmarshal(item, &record) == nil {
				found[record.ID.String()] = item
			}
		}
		for _, id := range batch {
			s.cache.keep(prefix+id, found[id])
		}
	}
	items := []json.RawMessage{}
	for _, id := range ids {
		if body := found[id]; string(body) != "null" {
			items = append(items, body)
		}
	}
	return items, nil
}

const (
	idsBatch = 50
)
