package httpapi_test

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	osexec "os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type fixture struct {
	url    string
	client *http.Client
	stop   func()
	db     *store.Store
	files  *media.Files
	queue  *queue.Queue
}

func studio(t *testing.T, dir, upstream string) fixture {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	db, err := openDB(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	// Library is part of every Studio; main migrates it as it loads.
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	accounts, err := auth.New(ctx, db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	rad := radiance.New(upstream, "fixture-key")
	providers := queue.RadianceProviders(rad, 20*time.Millisecond)
	providers["upscale"] = queue.NewUpscale(db, files, rad, 20*time.Millisecond)
	jobs := queue.New(ctx, db, files, hub, providers)
	if err := jobs.Resume(); err != nil {
		t.Fatal(err)
	}
	api := httpapi.API{Auth: accounts, DB: db, Events: hub, Media: files, Queue: jobs, Radiance: rad, PublicURL: "http://localhost"}
	server := httptest.NewServer(api.Handler())
	stop := sync.OnceFunc(func() {
		cancel()
		server.CloseClientConnections()
		server.Close()
		jobs.Wait()
		db.Close()
	})
	t.Cleanup(stop)
	f := fixture{url: server.URL, client: newClient(server), stop: stop, db: db, files: files, queue: jobs}
	request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	return f
}

// newClient signs in with its own cookies over the server's own transport, since
// any httptest.Server.Close closes http.DefaultTransport's idle connections and
// would break parallel tests' requests.
func newClient(server *httptest.Server) *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Transport: server.Client().Transport, Jar: jar, Timeout: 10 * time.Second}
}

// guest is f without its sign-in.
func (f fixture) guest() fixture {
	return fixture{url: f.url, client: &http.Client{Transport: f.client.Transport, Timeout: f.client.Timeout}}
}

func request(t *testing.T, f fixture, method, path, body string, headers map[string]string, status int) *http.Response {
	t.Helper()
	r, err := http.NewRequest(method, f.url+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range headers {
		r.Header.Set(name, value)
	}
	res, err := f.client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != status {
		defer res.Body.Close()
		data, _ := io.ReadAll(res.Body)
		t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.StatusCode, status, data)
	}
	return res
}

func readJSON[T any](t *testing.T, res *http.Response) T {
	t.Helper()
	defer res.Body.Close()
	var target T
	if err := json.NewDecoder(res.Body).Decode(&target); err != nil {
		t.Fatal(err)
	}
	return target
}

// chatReply answers a chat completion as Radiance does, with the whole reply in one streamed chunk.
func chatReply(w http.ResponseWriter, content string) {
	chunk, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"delta": map[string]string{"content": content}, "finish_reason": "stop"}}})
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", chunk)
}

type pages[T any] struct {
	Items      []T
	NextCursor string
}

func submit(t *testing.T, f fixture, kind string) store.Job {
	t.Helper()
	body := fmt.Sprintf(`{"kind":%q,"model":"fixture","request":{"prompt":"a gum tree"}}`, kind)
	return readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
}

type event struct {
	id, kind string
	data     []byte
}

func stream(t *testing.T, f fixture, last string) *bufio.Reader {
	t.Helper()
	// A stream outlasts the client's per-request timeout while a long job runs, so it has its own.
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	t.Cleanup(cancel)
	r, err := http.NewRequestWithContext(ctx, "GET", f.url+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Last-Event-ID", last)
	res, err := (&http.Client{Transport: f.client.Transport, Jar: f.client.Jar}).Do(r)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("GET /api/events: %v %v", res, err)
	}
	t.Cleanup(func() { res.Body.Close() })
	return bufio.NewReader(res.Body)
}

func until(t *testing.T, reader *bufio.Reader, accept func(event) bool) event {
	t.Helper()
	ev := event{}
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		line = strings.TrimSuffix(line, "\n")
		if line == "" {
			if ev.kind != "" && accept(ev) {
				return ev
			}
			ev = event{}
		} else if value, ok := strings.CutPrefix(line, "id: "); ok {
			ev.id = value
		} else if value, ok := strings.CutPrefix(line, "event: "); ok {
			ev.kind = value
		} else if value, ok := strings.CutPrefix(line, "data: "); ok {
			ev.data = []byte(value)
		}
	}
}

func eventOf(t *testing.T, reader *bufio.Reader, kind string) event {
	t.Helper()
	return until(t, reader, func(ev event) bool {
		if ev.kind == "job.failed" && kind != "job.failed" {
			t.Fatalf("job failed: %s", ev.data)
		}
		return ev.kind == kind
	})
}

func progress(t *testing.T, reader *bufio.Reader, wanted string) {
	t.Helper()
	until(t, reader, func(ev event) bool {
		if ev.kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.data)
		}
		return ev.kind == "job.progress" && bytes.Contains(ev.data, []byte(`"progress":`+wanted+","))
	})
}

var migratedTemplate = sync.OnceValue(func() string {
	dir, err := os.MkdirTemp("", "studio-template")
	if err != nil {
		panic(err)
	}
	path := filepath.Join(dir, "studio.db")
	db, err := store.Open(context.Background(), path)
	if err != nil {
		panic(err)
	}
	if err := library.Migrate(context.Background(), db); err != nil {
		panic(err)
	}
	db.Close()
	return path
})

// openDB opens a store at path, starting a new one from a copy of one already migrated, since migrating from
// nothing costs more than the rest of most tests.
func openDB(ctx context.Context, path string) (*store.Store, error) {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		data, err := os.ReadFile(migratedTemplate())
		if err != nil {
			return nil, err
		}
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return nil, err
		}
	}
	return store.Open(ctx, path)
}

// TestMain gives every test the same stand-in ffmpeg and fixture secrets, so tests can run in
// parallel instead of each setting the process environment.
func TestMain(m *testing.M) {
	root, err := os.MkdirTemp("", "studio-ffmpeg")
	if err != nil {
		panic(err)
	}
	// A prebuilt stand-in derivative keeps workflow tests independent of ffmpeg; a clip's last
	// frame and a ThumbHash's picture come back on stdout.
	script := "#!/bin/sh\nfor path do :; done\ncase \"$path\" in -|pipe:1) printf 'fixture frame';; *) printf 'fixture thumb' > \"$path\";; esac\n"
	if err := os.WriteFile(filepath.Join(root, "ffmpeg"), []byte(script), 0o700); err != nil {
		panic(err)
	}
	// The stand-in ffprobe hears a soundtrack in a file holding "fixture soundtrack", sees a 12 s
	// clip in one holding "fixture clip" and leaves any other file to the real one.
	real, _ := osexec.LookPath("ffprobe")
	probe := "#!/bin/sh\nfor path do :; done\n" +
		"if grep -q 'fixture soundtrack' \"$path\"; then printf '{\"streams\":[{\"codec_type\":\"video\"},{\"codec_type\":\"audio\"}],\"format\":{}}'\n" +
		"elif grep -q 'fixture clip' \"$path\"; then printf '{\"streams\":[{\"codec_type\":\"video\",\"width\":16,\"height\":16,\"r_frame_rate\":\"8/1\"}],\"format\":{\"duration\":\"12\"}}'\n" +
		"else exec " + cmp.Or(real, "false") + " \"$@\"\nfi\n"
	if err := os.WriteFile(filepath.Join(root, "ffprobe"), []byte(probe), 0o700); err != nil {
		panic(err)
	}
	// Written here, before any test forks: a fork under way while a script is written holds it
	// open, and running it then fails as busy.
	bench := "#!/bin/sh\n[ \"$BETTERBENCH_API_KEY\" = key ] || exit 1\nwhile [ $# -gt 1 ]; do [ \"$1\" = --out ] && out=$2; shift; done\ncat > \"$out\" <<'END'\n" + betterBenchFile + "\nEND\n"
	if err := os.WriteFile(filepath.Join(root, "fixture-betterbench"), []byte(bench), 0o700); err != nil {
		panic(err)
	}
	os.Setenv("PATH", root+string(os.PathListSeparator)+os.Getenv("PATH"))
	for name, value := range map[string]string{
		"RADIANCE_API_KEY":                "fixture",
		"STUDIO_TEST_CIVITAI":             "fixture-civitai",
		"STUDIO_TEST_CLIPROXY_MANAGEMENT": "management",
		"STUDIO_TEST_CLOUD":               "fixture",
		"STUDIO_TEST_CLOUD_KEY":           "fixture-gateway",
		"STUDIO_TEST_CREDITS_KEY":         "fixture-credit",
		"STUDIO_TEST_DREAM_CLOUD":         "fixture",
		"STUDIO_TEST_SIGNING":             strings.Repeat("test", 8),
	} {
		os.Setenv(name, value)
	}
	code := m.Run()
	os.RemoveAll(root)
	os.RemoveAll(filepath.Dir(migratedTemplate()))
	os.Exit(code)
}

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="
