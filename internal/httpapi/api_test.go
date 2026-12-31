package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
)

func TestReadyNeedsAWritableDataFolder(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root writes to a read-only folder")
	}
	dir := t.TempDir()
	f := apitest.Studio(t, dir, "")
	apitest.Request(t, f, "GET", "/api/ready", "", nil, 200).Body.Close()
	storage := filepath.Join(dir, "studio")
	if err := os.Chmod(storage, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(storage, 0o700) })
	apitest.Request(t, f, "GET", "/api/ready", "", nil, 503).Body.Close()
}

func TestUnknownPathsNotFound(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	apitest.Request(t, f, "GET", "/missing.js", "", nil, 404).Body.Close()
	apitest.Request(t, f, "GET", "/api/unknown", "", nil, 404).Body.Close()
	// Studio hands no session out as a token.
	apitest.Request(t, f, "POST", "/api/auth/token", "{}", nil, 404).Body.Close()
}

func TestSameOriginEnforcesEnvConfiguredPublicURL(t *testing.T) {
	t.Setenv("STUDIO_SERVER_PUBLIC_URL", "https://studio.example.org")
	dir := t.TempDir()
	db, err := apitest.OpenDB(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "local"}, "https://studio.example.org")
	if err != nil {
		t.Fatal(err)
	}
	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	list := config.Settings(nil)
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil)}
	handler := (httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, PublicURL: "https://studio.example.org"}).Handler()

	// HTTP downgrade on the same Host must be rejected when public-url is set via env var.
	req := httptest.NewRequest("POST", "http://studio.example.org/api/auth/logout", nil)
	req.Host = "studio.example.org"
	req.Header.Set("Origin", "http://studio.example.org")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("http origin downgrade answered %d, want 403", rec.Code)
	}

	// Matching configured public-url origin is allowed.
	req = httptest.NewRequest("POST", "https://studio.example.org/api/auth/logout", nil)
	req.Host = "studio.example.org"
	req.Header.Set("Origin", "https://studio.example.org")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("matching origin answered %d, want 204", rec.Code)
	}
}

// Chat and MCP are told the plugins that are on through maintenance, as Copy Diagnostics tells the web app.
func TestMaintenanceNamesThePluginsThatAreOn(t *testing.T) {
	t.Parallel()
	f, tools := everyTool(t)
	type health struct{ Plugins []string }
	shown := apitest.ReadJSON[health](t, apitest.Request(t, f, "GET", "/api/diagnostics", "", nil, 200))
	account, err := f.DB.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	status, err := tools["maintenance"].Call(t.Context(), account, json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(status)
	if told := apitest.ReadJSONBytes[struct{ Health health }](t, raw).Health; len(shown.Plugins) == 0 || !slices.Equal(told.Plugins, shown.Plugins) {
		t.Errorf("maintenance names %v, and diagnostics %v", told.Plugins, shown.Plugins)
	}
}
