// Package site is how Studio asks Civitai: answers accounts share for a while, waiting out its limits, the
// procedures its own site uses, the key a person connected, its rating levels, its refusals in Studio's
// words and its pictures. What the answers mean is for the parts that ask.
package site

import (
	"context"
	"crypto/cipher"
	"net/http"
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
)

// Service asks Civitai.
type Service struct {
	plugin.Services
	Client *remote.Client
	// key is Studio's own Civitai key, empty when it has none.
	key   string
	cache *answers
	// Connected reads the key an account connected, empty when it has none; nil where accounts connect none.
	Connected func(ctx context.Context, account int64) (string, error)
	// Download fetches media originals, from public addresses only.
	Download   *http.Client
	sealerMu   sync.Mutex
	sealerAEAD cipher.AEAD
}

// New asks Civitai through client, which carries Studio's own key.
func New(deps plugin.Services, client *remote.Client, key string) *Service {
	return &Service{Services: deps, Client: client, key: key, cache: &answers{entries: map[string]answer{}}, Download: remote.PublicMediaClient()}
}
