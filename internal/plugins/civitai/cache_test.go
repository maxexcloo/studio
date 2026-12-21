package civitai

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

func TestRateLimitPausesBrowsingForRetryAfterButNotForBackgroundChecks(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "120")
		w.WriteHeader(429)
	}))
	defer upstream.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	s := &service{client: client, cache: &answers{entries: map[string]answer{}}}
	var out any
	if err := s.get(context.WithValue(t.Context(), background{}, true), "/models/1", &out); !errors.Is(err, errBusy) {
		t.Fatalf("background check answered %v", err)
	}
	if !s.cache.paused.IsZero() {
		t.Fatal("a background check paused browsing")
	}
	if err := s.get(t.Context(), "/models/1", &out); !errors.Is(err, errBusy) {
		t.Fatalf("browsing answered %v", err)
	}
	if wait := time.Until(s.cache.paused); wait < 110*time.Second || wait > 120*time.Second {
		t.Fatalf("browsing paused for %v", wait)
	}
}
