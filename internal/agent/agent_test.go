package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const content = "fixture adapter weights"

func checksum(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

type fixture struct {
	client      *Client
	loras       string
	models      string
	hf, civitai *httptest.Server
	server      *Server
}

// newFixture serves fake Hugging Face and Civitai sources and an agent that trusts them.
func newFixture(t *testing.T, maxBytes int64, hf, civitai http.HandlerFunc) fixture {
	t.Helper()
	f := fixture{loras: t.TempDir(), models: t.TempDir(), hf: httptest.NewServer(hf), civitai: httptest.NewServer(civitai)}
	t.Cleanup(f.hf.Close)
	t.Cleanup(f.civitai.Close)
	if err := os.WriteFile(filepath.Join(f.models, "radiance.yaml"), []byte(fleetFixture), 0o644); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	server, err := New(ctx, Config{Key: "fixture-key", Directories: map[string][]string{"loras": {f.loras}, "models": {f.models}},
		Fleet: filepath.Join(f.models, "radiance.yaml"), MaxBytes: maxBytes, Sources: []Source{
			{Origin: f.civitai.URL, Token: "civitai-token"},
			{Origin: f.hf.URL, Token: "hf-token", HuggingFace: true},
		}})
	if err != nil {
		t.Fatal(err)
	}
	server.interval, server.retries = 0, nil
	api := httptest.NewServer(server.Handler())
	t.Cleanup(func() { cancel(); server.Wait(); api.Close(); server.close() })
	f.client, f.server = NewClient(api.URL, "fixture-key"), server
	return f
}

// huggingFace answers resolve links as Hugging Face does for LFS files: a redirect naming the
// file's SHA-256 and size, then the bytes from another path.
func huggingFace(t *testing.T, body, sha string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/resolve/"):
			if r.Header.Get("Authorization") != "Bearer hf-token" {
				t.Errorf("Hugging Face request without its token")
			}
			w.Header().Set("X-Linked-Etag", `"`+sha+`"`)
			w.Header().Set("X-Linked-Size", "23")
			http.Redirect(w, r, "/cdn/blob", http.StatusFound)
		case r.URL.Path == "/cdn/blob":
			w.Write([]byte(body))
		default:
			http.NotFound(w, r)
		}
	}
}

func civitaiFiles(t *testing.T, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer civitai-token" {
			t.Errorf("Civitai request without its token")
		}
		w.Write([]byte(body))
	}
}

func follow(t *testing.T, f fixture, id string) []Download {
	t.Helper()
	var states []Download
	if err := f.client.Follow(t.Context(), id, func(d Download) { states = append(states, d) }); err != nil {
		t.Fatal(err)
	}
	return states
}

func finished(t *testing.T, f fixture, r Request) Download {
	t.Helper()
	d, err := f.client.Start(t.Context(), r)
	if err != nil {
		t.Fatal(err)
	}
	states := follow(t, f, d.ID)
	return states[len(states)-1]
}

func noTemps(t *testing.T, dirs ...string) {
	t.Helper()
	for _, dir := range dirs {
		filepath.WalkDir(dir, func(p string, _ os.DirEntry, _ error) error {
			if strings.HasSuffix(p, tempSuffix) || strings.HasSuffix(p, uploadSuffix) {
				t.Errorf("temp file left behind: %s", p)
			}
			return nil
		})
	}
}

func TestHuggingFaceChecksum(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	d := finished(t, f, Request{URL: f.hf.URL + "/org/repo/resolve/main/adapter.safetensors", Directory: "loras", Name: "h3/adapter.safetensors"})
	if d.State != Done || !d.Verified || d.SHA256 != checksum(content) || d.Received != int64(len(content)) || d.Total != int64(len(content)) {
		t.Fatalf("unexpected download: %+v", d)
	}
	if data, err := os.ReadFile(filepath.Join(f.loras, "h3", "adapter.safetensors")); err != nil || string(data) != content {
		t.Fatalf("file not written: %v %q", err, data)
	}
	if d.Path != filepath.Join(f.loras, "h3", "adapter.safetensors") {
		t.Fatalf("unexpected path %s", d.Path)
	}

	f = newFixture(t, 1<<20, huggingFace(t, content, checksum("other weights")), civitaiFiles(t, content))
	d = finished(t, f, Request{URL: f.hf.URL + "/org/repo/resolve/main/adapter.safetensors", Directory: "loras", Name: "adapter.safetensors"})
	if d.State != Failed || !strings.Contains(d.Error, "checksum") {
		t.Fatalf("expected a checksum failure, got %+v", d)
	}
	if _, err := os.Stat(filepath.Join(f.loras, "adapter.safetensors")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a file that failed its checksum was kept")
	}
	noTemps(t, f.loras)
}

func TestCivitaiChecksum(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	url := f.civitai.URL + "/api/download/models/7"
	d := finished(t, f, Request{URL: url, Directory: "models", Name: "model.rad", SHA256: strings.ToUpper(checksum(content))})
	if d.State != Done || !d.Verified {
		t.Fatalf("unexpected download: %+v", d)
	}
	d = finished(t, f, Request{URL: url, Directory: "loras", Name: "wrong.safetensors", SHA256: checksum("other")})
	if d.State != Failed || !strings.Contains(d.Error, "checksum") {
		t.Fatalf("expected a checksum failure, got %+v", d)
	}
	d = finished(t, f, Request{URL: url, Directory: "loras", Name: "unverified.safetensors"})
	if d.State != Done || d.Verified {
		t.Fatalf("a download without a published checksum is unverified: %+v", d)
	}
	noTemps(t, f.loras, f.models)
}

func TestSizeLimit(t *testing.T) {
	stated := func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(content)) }
	unstated := func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(content[:10]))
		w.(http.Flusher).Flush()
		w.Write([]byte(content[10:]))
	}
	for name, source := range map[string]http.HandlerFunc{"stated": stated, "unstated": unstated} {
		f := newFixture(t, 16, huggingFace(t, content, checksum(content)), source)
		d := finished(t, f, Request{URL: f.civitai.URL + "/file", Directory: "loras", Name: "big.safetensors"})
		if d.State != Failed || !strings.Contains(d.Error, "limit") {
			t.Fatalf("%s length: expected the size limit, got %+v", name, d)
		}
		noTemps(t, f.loras)
	}
}

func TestRefusedPaths(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(f.loras, "escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.safetensors"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.safetensors"), filepath.Join(f.loras, "link.safetensors")); err != nil {
		t.Fatal(err)
	}
	url := f.civitai.URL + "/file"
	for _, r := range []Request{
		{URL: url, Directory: "loras", Name: "../x.safetensors"},
		{URL: url, Directory: "loras", Name: "/tmp/x.safetensors"},
		{URL: url, Directory: "loras", Name: "a/../x.safetensors"},
		{URL: url, Directory: "loras", Name: ".hidden.safetensors"},
		{URL: url, Directory: "loras", Name: "a/b/c.safetensors"},
		{URL: url, Directory: "loras", Name: "x.bin"},
		{URL: url, Directory: "models", Name: "sub/x.rad"},
		{URL: url, Directory: "models", Name: ".v2/x.rad"},
		{URL: url, Directory: "elsewhere", Name: "x.rad"},
		{URL: "http://example.com/x", Directory: "loras", Name: "x.safetensors"},
		{URL: url, Directory: "loras", Name: "x.safetensors", SHA256: "abc"},
	} {
		var refusal *Error
		if _, err := f.client.Start(t.Context(), r); !errors.As(err, &refusal) || refusal.Status != 400 {
			t.Errorf("%+v: expected a refusal, got %v", r, err)
		}
	}
	// os.Root refuses a folder that leads outside the directory.
	d := finished(t, f, Request{URL: url, Directory: "loras", Name: "escape/x.safetensors"})
	if d.State != Failed {
		t.Fatalf("wrote through a symlinked folder: %+v", d)
	}
	if _, err := os.Stat(filepath.Join(outside, "x.safetensors")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a file escaped the directory")
	}
	var refusal *Error
	if err := f.client.Remove(t.Context(), "loras", "", "link.safetensors"); !errors.As(err, &refusal) || refusal.Status != 400 {
		t.Fatalf("removed a symlink: %v", err)
	}
	if err := f.client.Remove(t.Context(), "loras", "", "escape/secret.safetensors"); err == nil {
		t.Fatal("removed a file through a symlinked folder")
	}
	listing, err := f.client.List(t.Context())
	if err != nil || len(listing.Files) != 0 {
		t.Fatalf("listed links: %+v %v", listing, err)
	}
	if _, err := os.Stat(filepath.Join(outside, "secret.safetensors")); err != nil {
		t.Fatal("a file outside the directory was removed")
	}
}

func TestDotDirectory(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	for _, name := range []string{".v2/flux.gguf", ".v2/.flux.gguf" + tempSuffix, ".v2/deep/x.gguf", ".hidden.gguf", ".a/.b/x.gguf"} {
		if err := os.MkdirAll(filepath.Join(f.models, filepath.Dir(name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(f.models, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	listing, err := f.client.List(t.Context())
	if err != nil || len(listing.Files) != 1 || listing.Files[0].Name != ".v2/flux.gguf" {
		t.Fatalf("unexpected listing: %+v %v", listing, err)
	}
	var refusal *Error
	for _, name := range []string{".v2/.flux.gguf" + tempSuffix, ".v2/deep/x.gguf", ".hidden.gguf"} {
		if err := f.client.Remove(t.Context(), "models", "", name); !errors.As(err, &refusal) || refusal.Status != 400 {
			t.Errorf("%s: expected a refusal, got %v", name, err)
		}
	}
	if _, err := f.client.Rename(t.Context(), "models", "", ".v2/flux.gguf", ".v2/moved.gguf"); !errors.As(err, &refusal) {
		t.Errorf("a rename into a dot directory: expected a refusal, got %v", err)
	}
	if moved, err := f.client.Rename(t.Context(), "models", "", ".v2/flux.gguf", "flux.gguf"); err != nil || moved.Name != "flux.gguf" {
		t.Fatalf("moving out of a dot directory: %+v %v", moved, err)
	}
	if err := f.client.Remove(t.Context(), "models", "", "flux.gguf"); err != nil {
		t.Fatal(err)
	}
}

func TestProgressListRemoveAndCancel(t *testing.T) {
	release := make(chan struct{})
	slow := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "23")
		w.Write([]byte(content[:10]))
		w.(http.Flusher).Flush()
		if r.URL.Path == "/stalled" {
			<-r.Context().Done()
			return
		}
		select {
		case <-release:
			w.Write([]byte(content[10:]))
		case <-r.Context().Done():
		}
	}
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), slow)
	d, err := f.client.Start(t.Context(), Request{URL: f.civitai.URL + "/file", Directory: "loras", Name: "slow.safetensors"})
	if err != nil {
		t.Fatal(err)
	}
	var states []Download
	err = f.client.Follow(t.Context(), d.ID, func(d Download) {
		states = append(states, d)
		if d.State == Downloading && d.Received == 10 {
			if _, err := f.client.Start(t.Context(), Request{URL: f.civitai.URL + "/file", Directory: "loras", Name: "slow.safetensors"}); err == nil {
				t.Error("started a second download of the same file")
			}
			close(release)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	last := states[len(states)-1]
	if states[0].ID != d.ID || last.State != Done || last.Received != 23 {
		t.Fatalf("unexpected progress: %+v", states)
	}

	listing, err := f.client.List(t.Context())
	if err != nil || len(listing.Files) != 1 || listing.Files[0].Name != "slow.safetensors" || listing.Files[0].Size != 23 ||
		len(listing.Downloads) != 1 || listing.Downloads[0].State != Done {
		t.Fatalf("unexpected listing: %+v %v", listing, err)
	}
	if _, err := f.client.Cancel(t.Context(), d.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.client.Remove(t.Context(), "loras", "", "slow.safetensors"); err != nil {
		t.Fatal(err)
	}
	var refusal *Error
	if err := f.client.Remove(t.Context(), "loras", "", "slow.safetensors"); !errors.As(err, &refusal) || refusal.Status != 404 {
		t.Fatalf("expected a missing file, got %v", err)
	}
	if listing, err := f.client.List(t.Context()); err != nil || len(listing.Files) != 0 || len(listing.Downloads) != 0 {
		t.Fatalf("expected an empty listing: %+v %v", listing, err)
	}

	// Cancelling a download in flight stops it and removes its temp file.
	d, err = f.client.Start(t.Context(), Request{URL: f.civitai.URL + "/stalled", Directory: "loras", Name: "stopped.safetensors"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, done := context.WithTimeout(t.Context(), 5*time.Second)
	defer done()
	f.client.Follow(ctx, d.ID, func(state Download) {
		if state.Received == 10 {
			done()
		}
	})
	if err := f.client.Remove(t.Context(), "loras", "", "stopped.safetensors"); !errors.As(err, &refusal) || refusal.Status != 409 {
		t.Fatalf("removed a file while it downloads: %v", err)
	}
	stopped, err := f.client.Cancel(t.Context(), d.ID)
	if err != nil || stopped.State != Cancelled {
		t.Fatalf("expected a cancelled download, got %+v %v", stopped, err)
	}
	noTemps(t, f.loras)
}

func TestFolders(t *testing.T) {
	f := newFixture(t, MaxBytes, nil, nil)
	folders, err := f.client.Folders(t.Context())
	if err != nil || folders["lora-dir"] != f.loras || folders["model-dir"] != f.models ||
		folders["radiance-config"] != filepath.Join(f.models, "radiance.yaml") {
		t.Fatalf("folders = %v, %v", folders, err)
	}
}

func TestKeyRequired(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	f.client.key = "wrong"
	var refusal *Error
	if _, err := f.client.List(t.Context()); !errors.As(err, &refusal) || refusal.Status != 401 {
		t.Fatalf("expected a refusal, got %v", err)
	}
}

func TestResume(t *testing.T) {
	var ranges []string
	honour := true
	source := func(w http.ResponseWriter, r *http.Request) {
		ranges = append(ranges, r.Header.Get("Range"))
		switch {
		case len(ranges) == 1:
			// Promise the whole file, send part of it and drop the connection.
			w.Header().Set("Content-Length", "23")
			w.Write([]byte(content[:10]))
		case r.Header.Get("Range") == "bytes=10-" && honour:
			w.Header().Set("Content-Range", "bytes 10-22/23")
			w.WriteHeader(http.StatusPartialContent)
			w.Write([]byte(content[10:]))
		default:
			w.Write([]byte(content))
		}
	}
	for _, supported := range []bool{true, false} {
		ranges, honour = nil, supported
		f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), source)
		r := Request{URL: f.civitai.URL + "/file", Directory: "loras", Name: "resumed.safetensors", SHA256: checksum(content)}
		if d := finished(t, f, r); d.State != Failed {
			t.Fatalf("expected an interrupted download, got %+v", d)
		}
		d := finished(t, f, r)
		if d.State != Done || !d.Verified || d.Received != 23 || ranges[1] != "bytes=10-" {
			t.Fatalf("range support %v: unexpected download %+v after requests %q", supported, d, ranges)
		}
		if data, err := os.ReadFile(filepath.Join(f.loras, "resumed.safetensors")); err != nil || string(data) != content {
			t.Fatalf("range support %v: file not written: %v %q", supported, err, data)
		}
		noTemps(t, f.loras)
	}
}

func TestStopKeepsProgressAndNameFromSource(t *testing.T) {
	source := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Disposition", `attachment; filename="named.safetensors"`)
		if r.Header.Get("Range") == "bytes=0-0" {
			return
		}
		w.Header().Set("Content-Length", "23")
		w.Write([]byte(content[:10]))
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), source)
	// A link that names no file takes the name its source gives.
	d, err := f.client.Start(t.Context(), Request{URL: f.civitai.URL + "/api/download/models/7", Directory: "loras", SHA256: checksum(content)})
	if err != nil || d.Name != "named.safetensors" {
		t.Fatalf("expected the source's name, got %+v %v", d, err)
	}
	ctx, done := context.WithTimeout(t.Context(), 5*time.Second)
	defer done()
	f.client.Follow(ctx, d.ID, func(state Download) {
		if state.Received == 10 {
			done()
		}
	})
	// Stopping a download that can resume keeps its partial file until the download is discarded.
	temp := filepath.Join(f.loras, tempName(d.Name))
	if stopped, err := f.client.Cancel(t.Context(), d.ID); err != nil || stopped.State != Cancelled {
		t.Fatalf("expected a cancelled download, got %+v %v", stopped, err)
	}
	if info, err := os.Stat(temp); err != nil || info.Size() != 10 {
		t.Fatalf("expected the partial file kept: %v", err)
	}
	if _, err := f.client.Cancel(t.Context(), d.ID); err != nil {
		t.Fatal(err)
	}
	noTemps(t, f.loras)
}

func TestReconnectAndRefusal(t *testing.T) {
	requests := 0
	source := func(w http.ResponseWriter, r *http.Request) {
		requests++
		switch {
		case requests <= 2:
			// Promise the whole file, send part of it and drop the connection.
			w.Header().Set("Content-Length", "23")
			w.Write([]byte(content[:10]))
		case r.Header.Get("Range") == "bytes=10-":
			w.Header().Set("Content-Range", "bytes 10-22/23")
			w.WriteHeader(http.StatusPartialContent)
			w.Write([]byte(content[10:]))
		default:
			t.Errorf("request %d did not resume: %q", requests, r.Header.Get("Range"))
		}
	}
	refuse := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusForbidden) }
	f := newFixture(t, 1<<20, refuse, source)
	f.server.retries = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	d, err := f.client.Start(t.Context(), Request{URL: f.civitai.URL + "/file", Directory: "loras", Name: "dropped.safetensors", SHA256: checksum(content)})
	if err != nil {
		t.Fatal(err)
	}
	states := follow(t, f, d.ID)
	last := states[len(states)-1]
	if last.State != Done || !last.Verified || last.Reconnecting || requests != 3 {
		t.Fatalf("unexpected download %+v after %d requests", last, requests)
	}

	// A refusal is not retried and names the page to visit.
	refused := finished(t, f, Request{URL: f.hf.URL + "/org/repo/resolve/main/gated.safetensors", Directory: "loras", Name: "gated.safetensors"})
	if refused.State != Failed || refused.Page != f.hf.URL+"/org/repo" {
		t.Fatalf("unexpected refusal: %+v", refused)
	}
	noTemps(t, f.loras)
}

// Stopping Studio cuts off a download its own agent runs, but not one studio-agent runs elsewhere.
func TestStoppingStudioCutsOffItsOwnDownloads(t *testing.T) {
	held := make(chan struct{})
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		<-held
		w.Write([]byte(content))
	}))
	defer source.Close()
	client, err := Start(t.Context(), Config{MaxBytes: 1 << 20, Sources: []Source{{Origin: source.URL}},
		Directories: map[string][]string{"loras": {t.TempDir()}, "models": {t.TempDir()}}})
	if err != nil {
		t.Fatal(err)
	}
	if client.Stops(t.Context()) {
		t.Error("an idle agent holds Studio back")
	}
	d, err := client.Start(t.Context(), Request{URL: source.URL + "/a.safetensors", Directory: "loras", Name: "a.safetensors"})
	if err != nil {
		t.Fatal(err)
	}
	if !client.Stops(t.Context()) {
		t.Error("a running download doesn't hold Studio back")
	}
	if elsewhere := NewClient(client.base, client.key); elsewhere.Stops(t.Context()) {
		t.Error("a download studio-agent runs elsewhere holds Studio back")
	}
	close(held)
	if err := client.Follow(t.Context(), d.ID, func(Download) {}); err != nil {
		t.Fatal(err)
	}
	if client.Stops(t.Context()) {
		t.Error("a finished download holds Studio back")
	}
}
