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

func TestRemoteThumbFastPathStaticWebP(t *testing.T) {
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
	var transcoded atomic.Int64
	files.remoteThumbnail = func(_ context.Context, input, output string) error {
		transcoded.Add(1)
		data, err := os.ReadFile(input)
		if err != nil {
			return err
		}
		return os.WriteFile(output, data, 0o600)
	}
	// Minimal static 800x600 VP8X WebP header (flags=0, width-1=799=0x031f, height-1=599=0x0257).
	staticWebP := []byte{
		'R', 'I', 'F', 'F', 22, 0, 0, 0, 'W', 'E', 'B', 'P',
		'V', 'P', '8', 'X', 10, 0, 0, 0,
		0x00, 0, 0, 0, 0x1f, 0x03, 0x00, 0x57, 0x02, 0x00,
	}
	w := httptest.NewRecorder()
	files.RemoteThumb(w, httptest.NewRequest(http.MethodGet, "/thumb", nil), "https://example.test/civitai.webp", func(context.Context) (io.ReadCloser, error) {
		return io.NopCloser(strings.NewReader(string(staticWebP))), nil
	})
	if w.Code != 200 || transcoded.Load() != 0 || len(w.Body.Bytes()) != len(staticWebP) {
		t.Fatalf("static webp fast path = %d transcoded=%d len=%d", w.Code, transcoded.Load(), len(w.Body.Bytes()))
	}
}

// A run that ends part-way leaves the files it was fetching, which the next clears; what it finished stays.
func TestStartClearsUnfinishedFiles(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "studio")
	for name, stays := range map[string]bool{
		".staging-1/0":                false,
		remoteDir + "/.made-abc.webp": false,
		remoteDir + "/.source-1":      false,
		remoteDir + "/abc.webp":       true,
		"ab/abcd":                     true,
	} {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
		defer func() {
			if _, err := os.Stat(path); (err == nil) != stays {
				t.Errorf("%s: %v", name, err)
			}
		}()
	}
	files, err := New(root, nil, events.New())
	if err != nil {
		t.Fatal(err)
	}
	if err := files.Close(); err != nil {
		t.Fatal(err)
	}
}
