// Package apitest starts Studio for HTTP tests, in httpapi and beside each plugin, and reads what it answers.
package apitest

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
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
	"golang.org/x/crypto/bcrypt"
)

// Fixture is a running Studio and a client signed in to it.
type Fixture struct {
	URL    string
	Client *http.Client
	Stop   func()
	DB     *store.Store
	Files  *media.Files
	Queue  *queue.Queue
	api    httpapi.API
}

// Again serves the same Studio at another address with its API changed, for no one signed in.
func (f Fixture) Again(t *testing.T, change func(*httpapi.API)) Fixture {
	t.Helper()
	change(&f.api)
	server := httptest.NewServer(f.api.Handler())
	t.Cleanup(func() { server.CloseClientConnections(); server.Close() })
	f.URL, f.Client = server.URL, NewClient(server)
	return f
}

// Studio starts a Studio without plugins, keeping its data in dir and asking upstream as Radiance.
func Studio(t *testing.T, dir, upstream string) Fixture {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	db, err := OpenDB(ctx, filepath.Join(dir, "studio.db"))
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
	providers := provider.Radiance(db, files, rad, 20*time.Millisecond)
	providers["upscale"] = provider.NewUpscale(db, files, rad, 20*time.Millisecond)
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
	f := Fixture{URL: server.URL, Client: NewClient(server), Stop: stop, DB: db, Files: files, Queue: jobs, api: api}
	OpenPage(t, f)
	return f
}

// OpenPage asks as a browser opening a page does, which starts single-user Studio's session.
func OpenPage(t *testing.T, f Fixture) {
	t.Helper()
	Request(t, f, "GET", "/api/me", "", map[string]string{"Sec-Fetch-Mode": "navigate"}, 200).Body.Close()
}

// NewClient signs in with its own cookies over the server's own transport, since
// any httptest.Server.Close closes http.DefaultTransport's idle connections and
// would break parallel tests' requests.
func NewClient(server *httptest.Server) *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Transport: server.Client().Transport, Jar: jar, Timeout: 10 * time.Second}
}

// Guest is f without its sign-in.
func (f Fixture) Guest() Fixture {
	return Fixture{URL: f.URL, Client: &http.Client{Transport: f.Client.Transport, Timeout: f.Client.Timeout}}
}

// Request sends a request as f's client and fails t unless it answers with status.
func Request(t *testing.T, f Fixture, method, path, body string, headers map[string]string, status int) *http.Response {
	t.Helper()
	r, err := http.NewRequest(method, f.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range headers {
		r.Header.Set(name, value)
	}
	res, err := f.Client.Do(r)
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

// ReadJSON decodes and closes res's body.
func ReadJSON[T any](t *testing.T, res *http.Response) T {
	t.Helper()
	defer res.Body.Close()
	var target T
	if err := json.NewDecoder(res.Body).Decode(&target); err != nil {
		t.Fatal(err)
	}
	return target
}

// ChatReply answers a chat completion as Radiance does, with the whole reply in one streamed chunk.
func ChatReply(w http.ResponseWriter, content string) {
	chunk, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"delta": map[string]string{"content": content}, "finish_reason": "stop"}}})
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", chunk)
}

// Pages is a page of a list and the cursor to the next.
type Pages[T any] struct {
	Items      []T
	NextCursor string
}

// Submit queues a job of kind for the fixture model.
func Submit(t *testing.T, f Fixture, kind string) jobs.Job {
	t.Helper()
	body := fmt.Sprintf(`{"kind":%q,"model":"fixture","request":{"prompt":"a gum tree"}}`, kind)
	return ReadJSON[jobs.Job](t, Request(t, f, "POST", "/api/jobs", body, nil, 202))
}

// Event is one server-sent event.
type Event struct {
	ID, Kind string
	Data     []byte
}

// Stream follows Studio's events from after last.
func Stream(t *testing.T, f Fixture, last string) *bufio.Reader {
	t.Helper()
	// A stream outlasts the client's per-request timeout while a long job runs, so it has its own.
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	t.Cleanup(cancel)
	r, err := http.NewRequestWithContext(ctx, "GET", f.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Last-Event-ID", last)
	res, err := (&http.Client{Transport: f.Client.Transport, Jar: f.Client.Jar}).Do(r)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("GET /api/events: %v %v", res, err)
	}
	t.Cleanup(func() { res.Body.Close() })
	return bufio.NewReader(res.Body)
}

// Until reads events until accept takes one.
func Until(t *testing.T, reader *bufio.Reader, accept func(Event) bool) Event {
	t.Helper()
	ev := Event{}
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		line = strings.TrimSuffix(line, "\n")
		if line == "" {
			if ev.Kind != "" && accept(ev) {
				return ev
			}
			ev = Event{}
		} else if value, ok := strings.CutPrefix(line, "id: "); ok {
			ev.ID = value
		} else if value, ok := strings.CutPrefix(line, "event: "); ok {
			ev.Kind = value
		} else if value, ok := strings.CutPrefix(line, "data: "); ok {
			ev.Data = []byte(value)
		}
	}
}

// EventOf reads events until one of kind, failing t on a failed job.
func EventOf(t *testing.T, reader *bufio.Reader, kind string) Event {
	t.Helper()
	return Until(t, reader, func(ev Event) bool {
		if ev.Kind == "job.failed" && kind != "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == kind
	})
}

// Progress reads events until a job reports progress wanted, failing t on a failed job.
func Progress(t *testing.T, reader *bufio.Reader, wanted string) {
	t.Helper()
	Until(t, reader, func(ev Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.progress" && bytes.Contains(ev.Data, []byte(`"progress":`+wanted+","))
	})
}

// OpenDB opens a store at path, starting a new one from a copy of one already migrated with
// Library, since migrating from nothing costs more than the rest of most tests.
func OpenDB(ctx context.Context, path string) (*store.Store, error) {
	return testsqlite.OpenLayered(ctx, path, libraryLayer)
}

// OpenStore is OpenDB in a folder of its own, closed as t ends.
func OpenStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := OpenDB(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

// libraryLayer is under every fixture's database: Library's records cost more to write than any plugin's tables.
var libraryLayer = testsqlite.Layer{Key: "library", Migrate: library.Migrate}

// Main, called from a package's TestMain, gives every test the same stand-in ffmpeg and fixture
// secrets, so tests can run in parallel instead of each setting the process environment.
func Main(m *testing.M) {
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
	bench := "#!/bin/sh\n[ \"$BETTERBENCH_API_KEY\" = key ] || exit 1\nwhile [ $# -gt 1 ]; do [ \"$1\" = --out ] && out=$2; shift; done\ncat > \"$out\" <<'END'\n" + BetterBenchFile + "\nEND\n"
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
	auth.PasswordCost = bcrypt.MinCost
	auth.WrongPasswordDelay = 0
	code := m.Run()
	os.RemoveAll(root)
	os.Exit(code)
}

// PNG is a one-pixel picture, base64-encoded.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="

// ToolReply is the result of an MCP tool call.
type ToolReply struct {
	IsError bool
	Content []struct{ Type, Text, MimeType string }
}

// ReadJSONBytes decodes data.
func ReadJSONBytes[T any](t *testing.T, data []byte) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

// BetterBenchFile is a BetterBench result, which Main's stand-in betterbench writes.
const BetterBenchFile = `{"schema":2,"betterbench_version":"0.9","env":{"timestamp":"2026-12-01T10:00:00+0000","model":"talker"},
	"single_stream":{"code":[{"ok":true,"ttft_ms":100,"decode_tps":40},{"ok":true,"ttft_ms":300,"decode_tps":60},{"ok":false,"decode_tps":1}]},
	"prefill":[{"target_depth":512,"pp_tps":[900,1100],"ttft_ms":[1,2]},{"target_depth":9000,"skipped":"too long"}]}`
