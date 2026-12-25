package httpapi_test

import (
	"database/sql"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	radianceapi "github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

type appSetting struct {
	Key     string
	Value   any
	Source  string
	Options string
	Restart bool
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
	restarted := make(chan struct{})
	settings := &httpapi.Settings{File: file, List: list, Running: file.Values(list, nil),
		Check: func(c config.Config, _ string) error {
			if c.Models.Embedding == "refused" {
				return errors.New("refused")
			}
			return nil
		},
		Restart: func() { close(restarted) }}
	// Nothing answers at Radiance's address, so the unset assistant models name none.
	api := httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}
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

	// Unset, While You're Away takes after While You're Here: the words for any model while that is
	// unset too and none is open, never its key, then its model.
	for _, key := range []string{"assistant.model", "assistant.away-model"} {
		if s := find(got, key); s.Effective != "Any Ready Text Model" {
			t.Errorf("%s with nothing to take after reads %q", key, s.Effective)
		}
	}
	got = apitest.ReadJSON[[]appSetting](t, apitest.Request(t, f, "PUT", "/api/admin/settings/assistant.model", `{"value":"writer"}`, nil, 200))
	if s := find(got, "assistant.away-model"); s.Effective != "writer" {
		t.Errorf("While You're Away reads %q, want While You're Here's model", s.Effective)
	}

	// Chat and MCP change them through the screen's own routes.
	admin := api.Admin()
	studio := tools.Studio(plugin.Services{Store: db, Admin: &admin, Enabled: func(string) bool { return true }})
	owner := store.Account{ID: 1, Role: store.Administrator}
	if _, err := studio["set_settings"].Call(t.Context(), owner, []byte(`{"app":{"models.vision":"other"}}`)); !errors.As(err, new(plugin.ToolError)) {
		t.Errorf("set_settings changed a studio.yaml value: %v", err)
	}
	changed, err := studio["set_settings"].Call(t.Context(), owner, []byte(`{"app":{"gallery.archive-unrated-days":30}}`))
	if err != nil {
		t.Fatal(err)
	}
	if rows := changed.(map[string]any)["app"].([]map[string]any); len(rows) != 1 || rows[0]["source"] != "app" {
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
	dead := httptest.NewServer(nil)
	dead.Close()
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
	settings := &httpapi.Settings{File: file, List: list, Running: file.Values(list, nil), Check: func(config.Config, string) error { return nil }}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New(radiance.URL, "")}.Handler())
	defer server.Close()
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}

	apitest.Request(t, f, "PUT", "/api/admin/settings/radiance.url", `{"value":"`+dead.URL+`"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/settings/radiance.url", `{"value":"`+radiance.URL+`"}`, nil, 200).Body.Close()
}
