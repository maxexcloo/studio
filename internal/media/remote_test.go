package media

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestRemoteThumbIsMadeOnceAndKept(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	release := make(chan struct{})
	files.remoteThumbnail = func(_ context.Context, input, output string) error {
		<-release
		source, err := os.ReadFile(input)
		if err != nil {
			return err
		}
		return os.WriteFile(output, append([]byte("thumb of "), source...), 0o600)
	}
	var fetches atomic.Int64
	fetch := func(context.Context) (io.ReadCloser, error) {
		fetches.Add(1)
		return io.NopCloser(strings.NewReader("picture")), nil
	}
	get := func(key string, fetch func(context.Context) (io.ReadCloser, error)) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		files.RemoteThumb(w, httptest.NewRequest(http.MethodGet, "/thumb", nil), key, fetch)
		return w
	}

	var wg sync.WaitGroup
	answers := make([]*httptest.ResponseRecorder, 3)
	for i := range answers {
		wg.Go(func() { answers[i] = get("https://example.test/a.jpeg", fetch) })
	}
	close(release)
	wg.Wait()
	for _, w := range answers {
		if w.Code != 200 || w.Body.String() != "thumb of picture" || w.Header().Get("Content-Type") != "image/webp" ||
			!strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Fatalf("thumbnail answer = %d %q %v", w.Code, w.Body.String(), w.Header())
		}
	}
	if get("https://example.test/a.jpeg", fetch).Code != 200 || fetches.Load() != 1 {
		t.Fatalf("the picture was fetched %d times", fetches.Load())
	}

	remoteRetry = 0
	var drops atomic.Int64
	dropping := func(ctx context.Context) (io.ReadCloser, error) {
		if drops.Add(1) == 1 {
			return nil, io.EOF
		}
		return fetch(ctx)
	}
	if w := get("https://example.test/dropped.jpeg", dropping); w.Code != 200 {
		t.Fatalf("a dropped connection was not tried again: %d", w.Code)
	}
	failing := func(context.Context) (io.ReadCloser, error) { return nil, errors.New("upstream is down") }
	if w := get("https://example.test/b.jpeg", failing); w.Code != http.StatusBadGateway {
		t.Fatalf("failed fetch answered %d", w.Code)
	}
	if w := get("https://example.test/b.jpeg", fetch); w.Code != 200 {
		t.Fatalf("a failed thumbnail was not tried again: %d", w.Code)
	}
}
