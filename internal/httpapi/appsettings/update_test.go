package appsettings_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/updater"
)

func TestAdminUpdateHiddenWithoutUpdater(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	db, err := apitest.OpenDB(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	settings := &appsettings.Settings{File: file, List: config.Settings(nil)}
	settings.Running = file.Values(settings.List, nil)
	srv := httptest.NewServer((httpapi.API{
		Auth: accounts, DB: db, Events: events.New(), Radiance: radiance.New("http://127.0.0.1:9", ""), PublicURL: "http://localhost", Settings: settings,
	}).Handler())
	defer srv.Close()

	res, err := srv.Client().Get(srv.URL + "/api/admin/update")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("GET /api/admin/update = %d, want 404", res.StatusCode)
	}

	var dep struct {
		Updates bool `json:"updates"`
	}
	getJSON(t, srv, "/api/settings/deployment", &dep)
	if dep.Updates {
		t.Fatal("deployment.updates should be false when Updater is nil")
	}

	var list []appSetting
	getJSON(t, srv, "/api/admin/settings", &list)
	for _, s := range list {
		if strings.HasPrefix(s.Key, "updates.") {
			t.Fatalf("updates setting %q should be hidden when Updater is nil", s.Key)
		}
	}
}

func TestAdminUpdateCheckApplyAndLiveMode(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	exe := filepath.Join(dir, "studio")
	if err := os.WriteFile(exe, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	newBin := []byte("new-binary")
	sum := sha256.Sum256(newBin)
	asset, _ := updater.AssetNameFor("studio", "linux", "amd64")

	var releaseSrv *httptest.Server
	releaseSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases/latest":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"tag_name": "2026.12.27.7600",
				"html_url": "https://github.com/maxexcloo/studio/releases/tag/2026.12.27.7600",
				"assets": []map[string]any{
					{"name": asset, "browser_download_url": releaseSrv.URL + "/bin"},
					{"name": "SHA256SUMS", "browser_download_url": releaseSrv.URL + "/sums"},
				},
			})
		case "/sums":
			fmt.Fprintf(w, "%s  %s\n", hex.EncodeToString(sum[:]), asset)
		case "/bin":
			_, _ = w.Write(newBin)
		}
	}))
	defer releaseSrv.Close()

	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	db, err := apitest.OpenDB(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	restarted := make(chan struct{}, 1)
	noExec := false
	upd := updater.New(updater.Options{
		ExecutablePath: exe,
		Version:        "2026.12.26.7564 (abc1234)",
		Mode:           updater.ModeCheck,
		GOOS:           "linux",
		GOARCH:         "amd64",
		ReleaseURL:     releaseSrv.URL + "/releases/latest",
		HTTPClient:     releaseSrv.Client(),
		VerifyExec:     &noExec,
		OnRestart:      func() { restarted <- struct{}{} },
	})
	settings := &appsettings.Settings{
		File:  file,
		List:  config.Settings(nil),
		Apply: func(c config.Config) { upd.SetMode(c.Updates.Mode) },
	}
	settings.Running = file.Values(settings.List, nil)
	api := httpapi.API{
		Auth: accounts, DB: db, Events: events.New(), Radiance: radiance.New("http://127.0.0.1:9", ""), PublicURL: "http://localhost", Settings: settings, Updater: upd,
	}
	srv := httptest.NewServer(api.Handler())
	defer srv.Close()

	var dep struct {
		Updates bool `json:"updates"`
	}
	getJSON(t, srv, "/api/settings/deployment", &dep)
	if !dep.Updates {
		t.Fatal("deployment.updates should be true when Updater is set")
	}

	// Updating updates.mode applies live without requiring a restart.
	req, _ := http.NewRequest(http.MethodPut, srv.URL+"/api/admin/settings/updates.mode", strings.NewReader(`{"value":"auto"}`))
	req.Header.Set("Content-Type", "application/json")
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var updatedSettings []appSetting
	if err := json.NewDecoder(res.Body).Decode(&updatedSettings); err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("PUT updates.mode = %d", res.StatusCode)
	}
	if upd.Status().Mode != updater.ModeAuto {
		t.Fatalf("updater mode = %q, want auto", upd.Status().Mode)
	}
	for _, s := range updatedSettings {
		if s.Key == "updates.mode" && s.Restart {
			t.Fatal("updates.mode should apply live without restart")
		}
	}

	// Check for updates finds 2026.12.27.7600.
	res, err = srv.Client().Post(srv.URL+"/api/admin/update/check", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	var checked updater.Status
	if err := json.NewDecoder(res.Body).Decode(&checked); err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK || !checked.Available || checked.Latest != "2026.12.27.7600" {
		t.Fatalf("check = %d %+v", res.StatusCode, checked)
	}

	// Apply downloads, verifies SHA-256, replaces binary and triggers restart.
	res, err = srv.Client().Post(srv.URL+"/api/admin/update", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusAccepted {
		t.Fatalf("POST /api/admin/update = %d, want 202", res.StatusCode)
	}
	select {
	case <-restarted:
	case <-time.After(2 * time.Second):
		t.Fatal("expected restart callback after update")
	}
	got, _ := os.ReadFile(exe)
	if string(got) != string(newBin) {
		t.Fatalf("binary = %q, want %q", got, newBin)
	}
}

func getJSON(t *testing.T, srv *httptest.Server, path string, out any) {
	t.Helper()
	res, err := srv.Client().Get(srv.URL + path)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET %s = %d", path, res.StatusCode)
	}
	if err := json.NewDecoder(res.Body).Decode(out); err != nil {
		t.Fatal(err)
	}
}
