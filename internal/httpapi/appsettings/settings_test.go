package appsettings_test

import (
	"bytes"
	"database/sql"
	"errors"
	"image"
	pngcodec "image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/plugin"
	radianceapi "github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type appSetting struct {
	Key      string
	Value    any
	Source   string
	EnvVar   string
	Options  string
	Writable bool
	Restart  bool
	// Effective is what stands in for an unset setting.
	Effective string
}

func TestAppSettingsLockFileValuesAndCheckChanges(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte(`
server: { host: 127.0.0.1, port: 8787, public-url: "http://localhost" }
data-dir: /data
auth: { mode: single-user }
radiance: { url: "http://radiance", api-key-env: RADIANCE_API_KEY }
models: { vision: from-file }
`), 0o444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(path, 0o600) })
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	db, err := apitest.OpenDB(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	held, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	list := config.Settings(nil)
	restarted := make(chan struct{})
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil),
		Check: func(c config.Config, _ string) error {
			if c.Models.Embedding == "refused" {
				return errors.New("refused")
			}
			return nil
		},
		Restart: func() { close(restarted) }}
	// Nothing answers at Radiance's address, so the unset assistant models name none.
	api := httpapi.API{Auth: held, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}
	find := func(list []appSetting, key string) appSetting {
		for _, s := range list {
			if s.Key == key {
				return s
			}
		}
		t.Fatalf("no setting %s", key)
		return appSetting{}
	}

	got := apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "GET", "/api/admin/settings", "", nil, 200))
	if s := find(got, "background.timezone"); s.Options != "timezone" {
		t.Errorf("timezone options %q", s.Options)
	}
	if s := find(got, "models.vision"); s.Source != "file" || s.Value != "from-file" || s.Restart {
		t.Errorf("file setting %+v", s)
	}
	apitest.Request(t, f, "PUT", "/api/admin/settings/models.vision", `{"value":"other"}`, nil, 409).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/server.port", `{"value":1}`, nil, 404).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/gallery.archive-unrated-days", `{"value":"many"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/gallery.archive-unrated-days", `{"value":-1}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":"refused"}`, nil, 400).Body.Close()

	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":"embed"}`, nil, 200))
	if s := find(got, "models.embedding"); s.Source != "app" || s.Value != "embed" || !s.Restart {
		t.Errorf("saved setting %+v", s)
	}
	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":null}`, nil, 200))
	if s := find(got, "models.embedding"); s.Source != "" || s.Restart {
		t.Errorf("cleared setting %+v", s)
	}

	// Unset, Background Text takes after Text: the words for any model while that is
	// unset too and none is open, never its key, then its model.
	for _, key := range []string{"models.text", "models.background-text"} {
		if s := find(got, key); s.Effective != "Any Ready Text Model" {
			t.Errorf("%s with nothing to take after reads %q", key, s.Effective)
		}
	}
	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.text", `{"value":"writer"}`, nil, 200))
	if s := find(got, "models.background-text"); s.Effective != "writer" {
		t.Errorf("Background Text reads %q, want Text's model", s.Effective)
	}

	// A setting for the whole Studio takes a preset everyone has, never an account's own.
	apitest.Request(t, f, "PUT", "/api/admin/settings/models.background-text", `{"value":"preset:own:Helper"}`, nil, 400).Body.Close()
	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.background-text", `{"value":"preset:everyone:Helper"}`, nil, 200))
	if s := find(got, "models.background-text"); s.Value != "preset:everyone:Helper" {
		t.Errorf("Background Text reads %v, want the preset", s.Value)
	}

	// Chat and MCP change them through the screen's own routes.
	admin := api.Admin()
	studio := httpapi.Tools(plugin.Services{Store: db, Admin: &admin, Enabled: func(string) bool { return true }})
	owner := accounts.Account{ID: 1, Role: accounts.Administrator}
	if _, err := studio["set_settings"].Call(t.Context(), owner, []byte(`{"app":{"models.vision":"other"}}`)); !errors.As(err, new(plugin.ToolError)) {
		t.Errorf("set_settings changed a studio.yaml value: %v", err)
	}
	changed, err := studio["set_settings"].Call(t.Context(), owner, []byte(`{"app":{"gallery.archive-unrated-days":30}}`))
	if err != nil {
		t.Fatal(err)
	}
	if rows := changed.(map[string]any)["app"].([]plugin.AppSetting); len(rows) != 1 || rows[0].Source != "app" {
		t.Errorf("set_settings answered %v", rows)
	}

	apitest.Request(t, f, "POST", "/api/admin/restart", "", nil, 202).Body.Close()
	select {
	case <-restarted:
	case <-time.After(5 * time.Second):
		t.Fatal("Studio did not restart")
	}

	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("UPDATE accounts SET role='user'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "GET", "/api/admin/settings", "", nil, 403).Body.Close()
	apitest.Request(t, f, "POST", "/api/admin/restart", "", nil, 403).Body.Close()
}

func TestRadianceAddressIsSavedOnlyWhenItAnswers(t *testing.T) {
	radiance := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"data":[]}`))
	}))
	defer radiance.Close()
	// Nothing listens on port 1, where a closed server's port may be another test's by now.
	const dead = "http://127.0.0.1:1"
	dir := t.TempDir()
	db, err := apitest.OpenDB(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	list := config.Settings(nil)
	file, _ := config.Read("")
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil), Check: func(config.Config, string) error { return nil }}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New(radiance.URL, "")}.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}

	apitest.Request(t, f, "PUT", "/api/admin/settings/radiance.url", `{"value":"`+dead+`"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/radiance.url", `{"value":"`+radiance.URL+`"}`, nil, 200).Body.Close()
}

func TestWritableStudioYAMLAndTestRadianceAndRenameMe(t *testing.T) {
	t.Setenv("STUDIO_TEST_RADIANCE_KEY", "secret-token")
	radiance := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`{"data":[{"id":"m1"},{"id":"m2"}]}`))
	}))
	defer radiance.Close()

	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte("# comment kept\nserver:\n  host: 127.0.0.1\n  port: 8787\nmodels:\n  vision: from-file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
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
	list := config.Settings(nil)
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil), Check: func(config.Config, string) error { return nil }}
	api := httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}

	// Writable studio.yaml exposes server/auth/env settings and writes edits to disk.
	got := apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "GET", "/api/admin/settings", "", nil, 200))
	find := func(items []appSetting, key string) appSetting {
		for _, s := range items {
			if s.Key == key {
				return s
			}
		}
		t.Fatalf("missing setting %s", key)
		return appSetting{}
	}
	if s := find(got, "models.vision"); s.Source != "file" || !s.Writable {
		t.Fatalf("models.vision = %+v, want source=file writable=true", s)
	}
	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.vision", `{"value":"updated"}`, nil, 200))
	if s := find(got, "models.vision"); s.Value != "updated" || s.Source != "file" || s.Restart {
		t.Fatalf("updated models.vision = %+v", s)
	}
	apitest.Request(t, f, "PUT", "/api/admin/settings/server.public-url", `{"value":"https://studio.example.org"}`, nil, 200).Body.Close()
	// Agent local directories can be saved one half at a time.
	apitest.Request(t, f, "PUT", "/api/admin/settings/agent.model-dir", `{"value":"/models"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/agent.lora-dir", `{"value":"/models/loras"}`, nil, 200).Body.Close()
	// Rejects raw secret values in -env fields.
	apitest.Request(t, f, "PUT", "/api/admin/settings/radiance.api-key-env", `{"value":"sk-raw-secret"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/radiance.api-key-env", `{"value":"STUDIO_TEST_RADIANCE_KEY"}`, nil, 200).Body.Close()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"# comment kept", "vision: updated", "public-url: https://studio.example.org", "model-dir: /models", "lora-dir: /models/loras", "api-key-env: STUDIO_TEST_RADIANCE_KEY"} {
		if !contains(string(raw), want) {
			t.Errorf("studio.yaml missing %q:\n%s", want, raw)
		}
	}

	// Test Radiance endpoint reports missing env var, auth failure, and live model count.
	type probeResult struct {
		OK         bool
		Models     int
		Error      string
		MissingEnv string
	}
	missing := apitest.ReadJSON[probeResult](t, apitest.Request(t, f, "POST", "/api/admin/radiance/test", `{"url":"`+radiance.URL+`","apiKeyEnv":"UNSET_RADIANCE_VAR"}`, nil, 200))
	if missing.OK || missing.MissingEnv != "UNSET_RADIANCE_VAR" {
		t.Fatalf("missing env test = %+v", missing)
	}
	ok := apitest.ReadJSON[probeResult](t, apitest.Request(t, f, "POST", "/api/admin/radiance/test", `{"url":"`+radiance.URL+`","apiKeyEnv":"STUDIO_TEST_RADIANCE_KEY"}`, nil, 200))
	if !ok.OK || ok.Models != 2 {
		t.Fatalf("valid radiance test = %+v", ok)
	}

	// PATCH /api/me renames the signed-in account's display name.
	renamed := apitest.ReadJSON[struct{ Name string }](t, apitest.Request(t, f, "PATCH", "/api/me", `{"name":"Ada Lovelace"}`, nil, 200))
	if renamed.Name != "Ada Lovelace" {
		t.Fatalf("renamed = %+v", renamed)
	}
	me := apitest.ReadJSON[struct{ Name string }](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	if me.Name != "Ada Lovelace" {
		t.Fatalf("GET /api/me after rename = %+v", me)
	}
}

func TestStudioRestartsOnlyWithSettingsItStartsWith(t *testing.T) {
	path := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(path, []byte("server: { port: 8787 }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	db := apitest.OpenStore(t)
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	list := config.Settings(nil)
	restarted := make(chan struct{})
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil),
		Restart: func() { close(restarted) }}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}
	put := func(key, value string, status int) {
		t.Helper()
		apitest.Request(t, f, "PUT", "/api/admin/settings/"+key, `{"value":`+value+`}`, nil, status).Body.Close()
	}

	for _, address := range []string{"studio.example.org", "ftp://studio.example.org", "https://studio.example.org/studio", "https://studio.example.org?a=b", "https://ada@studio.example.org"} {
		put("server.public-url", `"`+address+`"`, 400)
	}
	put("server.public-url", `"HTTPS://Studio.Example.org:443/"`, 200)
	if raw, err := os.ReadFile(path); err != nil || !strings.Contains(string(raw), "https://studio.example.org") || strings.Contains(string(raw), ":443") {
		t.Errorf("saved address: %s, %v", raw, err)
	}

	// Half of single sign-on holds a restart, not other settings.
	put("auth.mode", `"oidc"`, 200)
	put("models.vision", `"vision"`, 200)
	refused := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, f, "POST", "/api/admin/restart", "", nil, 409))
	if !strings.Contains(refused.Error, "auth.issuer is required") {
		t.Errorf("restart refused with %q", refused.Error)
	}
	put("auth.mode", `"single-user"`, 200)
	// Nor does a plugin whose key is unset, which waits for it.
	settings.Check = func(config.Config, string) error { return &plugin.EnvError{} }
	apitest.Request(t, f, "POST", "/api/admin/restart", "", nil, 202).Body.Close()
	select {
	case <-restarted:
	case <-time.After(5 * time.Second):
		t.Fatal("Studio did not restart")
	}
}

func contains(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexString(s, sub) >= 0)
}

func indexString(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func TestEnvVarLocksSettingAndExposesEnvVar(t *testing.T) {
	t.Setenv("STUDIO_MODELS_VISION", "env-vision")
	t.Setenv("STUDIO_SERVER_PORT", "9191")

	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte("server:\n  port: 8787\nmodels:\n  vision: file-vision\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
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
	list := config.Settings(nil)
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil), Check: func(config.Config, string) error { return nil }}
	api := httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}

	got := apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "GET", "/api/admin/settings", "", nil, 200))
	find := func(items []appSetting, key string) appSetting {
		for _, s := range items {
			if s.Key == key {
				return s
			}
		}
		t.Fatalf("missing setting %s", key)
		return appSetting{}
	}
	if s := find(got, "models.vision"); s.Source != "env" || s.Value != "env-vision" || s.EnvVar != "STUDIO_MODELS_VISION" {
		t.Fatalf("models.vision = %+v, want source=env value=env-vision envVar=STUDIO_MODELS_VISION", s)
	}
	if s := find(got, "server.port"); s.Source != "env" || s.Value != float64(9191) || s.EnvVar != "STUDIO_SERVER_PORT" {
		t.Fatalf("server.port = %+v, want source=env value=9191 envVar=STUDIO_SERVER_PORT", s)
	}
	if s := find(got, "models.embedding"); s.EnvVar != "STUDIO_MODELS_EMBEDDING" {
		t.Fatalf("models.embedding envVar = %q, want STUDIO_MODELS_EMBEDDING", s.EnvVar)
	}

	// Environment overrides cannot be edited even when studio.yaml is writable.
	type problem struct{ Error string }
	p1 := apitest.ReadJSON[problem](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.vision", `{"value":"other"}`, nil, 409))
	if !contains(p1.Error, "STUDIO_MODELS_VISION") {
		t.Errorf("409 error = %q, want STUDIO_MODELS_VISION", p1.Error)
	}
	p2 := apitest.ReadJSON[problem](t, apitest.Request(t, f, "PUT", "/api/admin/settings/server.port", `{"value":8080}`, nil, 409))
	if !contains(p2.Error, "STUDIO_SERVER_PORT") {
		t.Errorf("409 error = %q, want STUDIO_SERVER_PORT", p2.Error)
	}

	// Non-env settings write cleanly to studio.yaml and reset cleanly from both YAML and SQLite.
	if err := db.Settings.SaveSetting(t.Context(), 1, "models.embedding", "stale-db", nil); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":"from-ui"}`, nil, 200).Body.Close()
	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":null}`, nil, 200))
	if s := find(got, "models.embedding"); s.Source != "" || s.Value != nil {
		t.Fatalf("cleared models.embedding = %+v, want unset", s)
	}
}

func TestExportSettingsEndpoint(t *testing.T) {
	const radianceSecret = "top-secret-radiance-export-check"
	t.Setenv("EXPORT_TEST_RADIANCE_KEY", radianceSecret)
	t.Setenv("STUDIO_SERVER_PORT", "9292")

	dir := t.TempDir()
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, []byte(`
server: { host: 127.0.0.1, port: 8787, public-url: "https://studio.example.org" }
radiance: { url: "http://radiance:8000", api-key-env: EXPORT_TEST_RADIANCE_KEY }
library:
  adapter-paths:
    sample: /models/loras/sample.safetensors
`), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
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
	list := config.Settings(nil)
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil)}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}
	// Trigger single-user account creation, then store an app setting in SQLite.
	apitest.Request(t, f, "GET", "/api/admin/settings", "", nil, 200).Body.Close()
	if err := db.Settings.SaveSetting(t.Context(), 1, "models.vision", "vision-db", nil); err != nil {
		t.Fatal(err)
	}

	res := apitest.Request(t, f, "GET", "/api/settings/export", "", nil, 200)
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if ct := res.Header.Get("Content-Type"); ct != "application/yaml; charset=utf-8" {
		t.Errorf("Content-Type = %q, want application/yaml; charset=utf-8", ct)
	}
	if cd := res.Header.Get("Content-Disposition"); cd != `attachment; filename="studio.yaml"` {
		t.Errorf("Content-Disposition = %q", cd)
	}
	if cc := res.Header.Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", cc)
	}
	text := string(raw)
	for _, want := range []string{
		"port: 9292",
		"public-url: https://studio.example.org",
		"api-key-env: EXPORT_TEST_RADIANCE_KEY",
		"vision: vision-db",
		"sample: /models/loras/sample.safetensors",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("exported YAML missing %q:\n%s", want, text)
		}
	}
	for _, forbidden := range []string{radianceSecret, "host: 127.0.0.1"} {
		if strings.Contains(text, forbidden) {
			t.Errorf("exported YAML should not contain %q:\n%s", forbidden, text)
		}
	}
	// Round-trips cleanly through config.Read + config.Resolve.
	t.Setenv("STUDIO_SERVER_PORT", "")
	exported := filepath.Join(dir, "downloaded.yaml")
	if err := os.WriteFile(exported, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	reloaded, err := config.Read(exported)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := reloaded.Resolve(list, nil)
	if err != nil {
		t.Fatalf("Resolve(downloaded): %v\n%s", err, text)
	}
	if cfg.Server.Port != 9292 || cfg.Models.Vision != "vision-db" || cfg.Radiance.APIKey != radianceSecret {
		t.Errorf("round-tripped config = %+v", cfg)
	}

	// Non-admin receives 403.
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("UPDATE accounts SET role='user'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "GET", "/api/settings/export", "", nil, 403).Body.Close()
}

func TestTheChosenMaskModelMasks(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	db, err := apitest.OpenDB(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	client, everyone := radianceapi.New(upstream.URL, ""), accounts.Account{Access: accounts.Access{AllModels: true}}
	var picture bytes.Buffer
	if err := pngcodec.Encode(&picture, image.NewGray(image.Rect(0, 0, 64, 64))); err != nil {
		t.Fatal(err)
	}
	// FineMaskModel masks nearer the picture's edge than MaskModel, the first listed.
	for _, c := range []struct {
		model string
		edge  bool
	}{{"", false}, {radiancefake.FineMaskModel, true}, {radiancefake.MaskModel, false}, {"", false}} {
		client.SetMaskModel(c.model)
		reply, err := client.SubjectMask(t.Context(), db.Models, everyone, picture.Bytes(), "image/png")
		if err != nil {
			t.Fatal(err)
		}
		mask, err := pngcodec.Decode(bytes.NewReader(reply))
		if err != nil {
			t.Fatal(err)
		}
		if y, _, _, _ := mask.At(10, 32).RGBA(); (y != 0) != c.edge {
			t.Errorf("with %q chosen, the other model made the mask", c.model)
		}
	}
	for _, model := range []string{"uninstalled", radiancefake.ImageModel} {
		client.SetMaskModel(model)
		if _, err := client.SubjectMask(t.Context(), db.Models, everyone, picture.Bytes(), "image/png"); !errors.Is(err, radianceapi.ErrMaskModelGone) {
			t.Errorf("%s isn't a mask model here, and another stood in: %v", model, err)
		}
	}

	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	file, err := config.Read("")
	if err != nil {
		t.Fatal(err)
	}
	list := config.Settings(nil)
	api := httpapi.API{Auth: accounts, DB: db, Events: events.New(), Radiance: client, Settings: &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil),
		Apply: func(c config.Config) { client.SetMaskModel(c.Models.Mask) }}}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}
	setting := func(method, path, body string) appSetting {
		t.Helper()
		got := apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, method, path, body, nil, 200))
		return got[slices.IndexFunc(got, func(s appSetting) bool { return s.Key == "models.mask" })]
	}
	if s := setting("GET", "/api/admin/settings", ""); s.Options != "models:mask" || s.Effective != radiancefake.MaskModel {
		t.Fatalf("unset, the setting should show the model used: %+v", s)
	}
	if s := setting("PUT", "/api/admin/settings/models.mask", `{"value":"`+radiancefake.FineMaskModel+`"}`); s.Value != radiancefake.FineMaskModel || s.Restart {
		t.Fatalf("a chosen mask model should apply at once: %+v", s)
	}
	if _, err := client.SubjectMask(t.Context(), db.Models, everyone, picture.Bytes(), "image/png"); err != nil {
		t.Fatal(err)
	}
}
