package updater

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestVersionParsingAndComparison(t *testing.T) {
	t.Parallel()
	if got := CurrentTag("2026.12.26.7564 (996bafd)"); got != "2026.12.26.7564" {
		t.Fatalf("CurrentTag = %q", got)
	}
	if got := CurrentTag("dev"); got != "" {
		t.Fatalf("CurrentTag(dev) = %q, want empty", got)
	}
	if !IsNewer("2026.12.26.7564", "2026.12.26.7600") {
		t.Error("expected newer run number")
	}
	if !IsNewer("v2026.12.26.7564", "v2026.12.26.7600") {
		t.Error("expected v-prefixed versions to compare")
	}
	if !IsNewer("2026.9.26.7564", "2026.12.1.100") {
		t.Error("expected numeric month comparison (12 > 9)")
	}
	if IsNewer("2026.12.26.7564", "2026.12.26.7564") {
		t.Error("equal versions should not be newer")
	}
	if IsNewer("2026.12.26.7564", "2026.12.25.9999") {
		t.Error("older version should not be newer")
	}
	if IsNewer("", "2026.12.26.7564") {
		t.Error("dev build should never report newer")
	}
}

func TestAssetName(t *testing.T) {
	t.Parallel()
	cases := map[[2]string]string{
		{"darwin", "amd64"}:  "studio-Darwin-x86_64",
		{"darwin", "arm64"}:  "studio-Darwin-arm64",
		{"linux", "amd64"}:   "studio-Linux-x86_64",
		{"linux", "arm64"}:   "studio-Linux-aarch64",
		{"windows", "amd64"}: "studio-Windows-x86_64.exe",
	}
	for pair, want := range cases {
		got, ok := AssetNameFor("studio", pair[0], pair[1])
		if !ok || got != want {
			t.Errorf("AssetName(%q, %q) = (%q, %v), want (%q, true)", pair[0], pair[1], got, ok, want)
		}
	}
	if _, ok := AssetNameFor("studio", "freebsd", "amd64"); ok {
		t.Error("expected unsupported platform to return false")
	}
	if got, ok := AssetNameFor("studio-agent", "linux", "arm64"); !ok || got != "studio-agent-Linux-aarch64" {
		t.Errorf("AssetNameFor(studio-agent, linux, arm64) = (%q, %v)", got, ok)
	}
	if got, ok := AssetNameFor("studio-agent", "windows", "amd64"); !ok || got != "studio-agent-Windows-x86_64.exe" {
		t.Errorf("AssetNameFor(studio-agent, windows, amd64) = (%q, %v)", got, ok)
	}
}

func TestInContainerEnv(t *testing.T) {
	t.Setenv("STUDIO_CONTAINER", "1")
	if !InContainer() {
		t.Error("expected STUDIO_CONTAINER=1 to detect container")
	}
}

func TestCheckETagAndApply(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("shell script smoke-check test runs on Unix")
	}
	dir := t.TempDir()
	exe := filepath.Join(dir, "studio")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\necho '2026.12.26.7564 (old)'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	newBinary := []byte("#!/bin/sh\necho '2026.12.27.7600 (new)'\n")
	sum := sha256.Sum256(newBinary)
	asset, ok := AssetNameFor("studio", runtime.GOOS, runtime.GOARCH)
	if !ok {
		t.Skipf("unsupported test platform %s/%s", runtime.GOOS, runtime.GOARCH)
	}

	var releaseHits atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases/latest":
			releaseHits.Add(1)
			if r.Header.Get("If-None-Match") == `"v7600"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", `"v7600"`)
			_ = json.NewEncoder(w).Encode(releaseResponse{
				TagName: "2026.12.27.7600",
				HTMLURL: "https://github.com/maxexcloo/studio/releases/tag/2026.12.27.7600",
				Assets: []releaseAsset{
					{Name: asset, BrowserDownloadURL: srv.URL + "/assets/" + asset},
					{Name: "SHA256SUMS", BrowserDownloadURL: srv.URL + "/assets/SHA256SUMS"},
				},
			})
		case "/assets/SHA256SUMS":
			fmt.Fprintf(w, "%s  %s\n", hex.EncodeToString(sum[:]), asset)
		case "/assets/" + asset:
			_, _ = w.Write(newBinary)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	u := New(Options{
		ExecutablePath: exe,
		Version:        "2026.12.26.7564 (996bafd)",
		Mode:           ModeCheck,
		ReleaseURL:     srv.URL + "/releases/latest",
		HTTPClient:     srv.Client(),
	})

	// First check populates latest release and ETag.
	status, err := u.Check(context.Background())
	if err != nil {
		t.Fatalf("Check failed: %v", err)
	}
	if !status.Available || status.Latest != "2026.12.27.7600" || status.State != StateIdle {
		t.Fatalf("unexpected status after check: %+v", status)
	}

	// Second check gets 304 Not Modified and preserves state.
	status, err = u.Check(context.Background())
	if err != nil {
		t.Fatalf("second Check failed: %v", err)
	}
	if !status.Available || status.Latest != "2026.12.27.7600" || releaseHits.Load() != 2 {
		t.Fatalf("unexpected status after 304: %+v (hits=%d)", status, releaseHits.Load())
	}

	// Apply verifies SHA-256, runs `<tmp> version`, and swaps the binary in place.
	status, err = u.Apply(context.Background(), false)
	if err != nil {
		t.Fatalf("Apply failed: %v", err)
	}
	if status.State != StateRestarting || status.Available {
		t.Fatalf("unexpected status after Apply: %+v", status)
	}
	got, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(newBinary) {
		t.Fatalf("binary was not replaced: got %q", got)
	}
	if _, err := u.Check(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("Check while restarting = %v, want ErrBusy", err)
	}
	if _, err := u.StartApply(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("StartApply while restarting = %v, want ErrBusy", err)
	}
}

func TestApplyRejectsBadChecksum(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	exe := filepath.Join(dir, "studio")
	orig := []byte("original-binary")
	if err := os.WriteFile(exe, orig, 0o755); err != nil {
		t.Fatal(err)
	}
	asset, ok := AssetNameFor("studio", "linux", "amd64")
	if !ok {
		t.Fatal("linux/amd64 missing")
	}
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases/latest":
			_ = json.NewEncoder(w).Encode(releaseResponse{
				TagName: "2026.12.27.7600",
				Assets: []releaseAsset{
					{Name: asset, BrowserDownloadURL: srv.URL + "/bin"},
					{Name: "SHA256SUMS", BrowserDownloadURL: srv.URL + "/sums"},
				},
			})
		case "/sums":
			fmt.Fprintf(w, "%064x  %s\n", 1, asset)
		case "/bin":
			_, _ = w.Write([]byte("tampered-binary"))
		}
	}))
	defer srv.Close()

	noExec := false
	u := New(Options{
		ExecutablePath: exe,
		Version:        "2026.12.26.7564 (abc1234)",
		GOOS:           "linux",
		GOARCH:         "amd64",
		ReleaseURL:     srv.URL + "/releases/latest",
		HTTPClient:     srv.Client(),
		VerifyExec:     &noExec,
	})
	if _, err := u.Apply(context.Background(), false); err == nil {
		t.Fatal("expected checksum mismatch error")
	}
	got, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(orig) {
		t.Fatal("original binary should remain untouched after checksum failure")
	}
}

func TestReplaceBinaryWindowsRollbackAndCleanup(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	exe := filepath.Join(dir, "studio.exe")
	tmp := filepath.Join(dir, ".studio-update-tmp")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tmp, []byte("new"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := replaceBinary(exe, tmp, "windows"); err != nil {
		t.Fatalf("replaceBinary windows: %v", err)
	}
	got, _ := os.ReadFile(exe)
	if string(got) != "new" {
		t.Fatalf("got %q, want new", got)
	}
	if _, err := os.Stat(exe + ".old"); err != nil {
		t.Fatalf("expected .old backup to exist: %v", err)
	}
	CleanupOld(exe)
	if _, err := os.Stat(exe + ".old"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected .old backup to be removed, got %v", err)
	}
}

func TestAutoUpdateWaitsForIdle(t *testing.T) {
	t.Parallel()
	exe := filepath.Join(t.TempDir(), "studio")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	newBinary := []byte("new-binary")
	sum := sha256.Sum256(newBinary)
	asset, _ := AssetNameFor("studio", "linux", "amd64")
	const host = "http://releases.example"
	release, err := json.Marshal(releaseResponse{TagName: "2026.12.27.7600", Assets: []releaseAsset{
		{Name: asset, BrowserDownloadURL: host + "/bin"},
		{Name: "SHA256SUMS", BrowserDownloadURL: host + "/sums"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{
		"/releases/latest": release,
		"/sums":            fmt.Appendf(nil, "%s  %s\n", hex.EncodeToString(sum[:]), asset),
		"/bin":             newBinary,
	}

	// The clock moves only once the update has nothing left to do but wait, however slow the machine.
	synctest.Test(t, func(t *testing.T) {
		var idle, restarted atomic.Bool
		var asked atomic.Int32
		noExec := false
		u := New(Options{
			ExecutablePath: exe,
			Version:        "2026.12.26.7564 (abc1234)",
			Mode:           ModeAuto,
			GOOS:           "linux",
			GOARCH:         "amd64",
			ReleaseURL:     host + "/releases/latest",
			HTTPClient: &http.Client{Transport: answer(func(r *http.Request) (*http.Response, error) {
				body, ok := files[r.URL.Path]
				if !ok {
					return nil, fmt.Errorf("nothing at %s", r.URL)
				}
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body)), ContentLength: int64(len(body)), Request: r}, nil
			})},
			Interval:     time.Hour,
			StartupDelay: time.Second,
			IdlePoll:     time.Second,
			VerifyExec:   &noExec,
			IsIdle:       func() bool { asked.Add(1); return idle.Load() },
			OnRestart:    func() { restarted.Store(true) },
		})
		go u.Run(t.Context())

		// While busy, the update keeps asking and must not install yet.
		time.Sleep(time.Minute)
		synctest.Wait()
		if got, _ := os.ReadFile(exe); restarted.Load() || string(got) != "old" || asked.Load() < 2 {
			t.Fatalf("while jobs ran: restarted %v, binary %q, asked whether idle %d times", restarted.Load(), got, asked.Load())
		}

		// Once idle, it installs and restarts.
		idle.Store(true)
		time.Sleep(time.Minute)
		synctest.Wait()
		if got, _ := os.ReadFile(exe); !restarted.Load() || !bytes.Equal(got, newBinary) {
			t.Fatalf("once idle: restarted %v, binary %q", restarted.Load(), got)
		}
	})
}

func TestDevBuildRefusesAutoApplyWithoutForce(t *testing.T) {
	t.Parallel()
	u := New(Options{
		ExecutablePath: filepath.Join(t.TempDir(), "studio"),
		Version:        "dev",
		Mode:           ModeAuto,
	})
	if _, err := u.Apply(context.Background(), false); !errors.Is(err, ErrDevBuild) {
		t.Fatalf("Apply(dev) err = %v, want ErrDevBuild", err)
	}
	if _, err := u.StartApply(context.Background()); !errors.Is(err, ErrDevBuild) {
		t.Fatalf("StartApply(dev) err = %v, want ErrDevBuild", err)
	}
}
