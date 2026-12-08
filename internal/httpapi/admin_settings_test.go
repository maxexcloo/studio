package httpapi_test

import (
	"database/sql"
	"errors"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	radianceapi "github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type appSetting struct {
	Key     string
	Value   any
	Source  string
	Options string
	Restart bool
}

func TestAppSettingsLockFileValuesAndCheckChanges(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("RADIANCE_API_KEY", "fixture")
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
	db, err := store.Open(t.Context(), filepath.Join(dir, "studio.db"))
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
		Check: func(c config.Config) error {
			if c.Models.Embedding == "refused" {
				return errors.New("refused")
			}
			return nil
		},
		Restart: func() { close(restarted) }}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings}.Handler())
	defer server.Close()
	jar, _ := cookiejar.New(nil)
	f := fixture{url: server.URL, client: &http.Client{Jar: jar, Timeout: 10 * time.Second}, db: db}
	find := func(list []appSetting, key string) appSetting {
		for _, s := range list {
			if s.Key == key {
				return s
			}
		}
		t.Fatalf("no setting %s", key)
		return appSetting{}
	}

	got := readJSON[[]appSetting](t, request(t, f, "GET", "/api/admin/settings", "", nil, 200))
	if s := find(got, "background.timezone"); s.Options != "timezone" {
		t.Errorf("timezone options %q", s.Options)
	}
	if s := find(got, "models.vision"); s.Source != "file" || s.Value != "from-file" || s.Restart {
		t.Errorf("file setting %+v", s)
	}
	request(t, f, "PUT", "/api/admin/settings/models.vision", `{"value":"other"}`, nil, 409).Body.Close()
	request(t, f, "PUT", "/api/admin/settings/server.port", `{"value":1}`, nil, 404).Body.Close()
	request(t, f, "PUT", "/api/admin/settings/background.max-per-minute", `{"value":"many"}`, nil, 400).Body.Close()
	request(t, f, "PUT", "/api/admin/settings/background.max-per-minute", `{"value":0}`, nil, 400).Body.Close()
	request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":"refused"}`, nil, 400).Body.Close()

	got = readJSON[[]appSetting](t, request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":"embed"}`, nil, 200))
	if s := find(got, "models.embedding"); s.Source != "app" || s.Value != "embed" || !s.Restart {
		t.Errorf("saved setting %+v", s)
	}
	got = readJSON[[]appSetting](t, request(t, f, "PUT", "/api/admin/settings/models.embedding", `{"value":null}`, nil, 200))
	if s := find(got, "models.embedding"); s.Source != "" || s.Restart {
		t.Errorf("cleared setting %+v", s)
	}

	request(t, f, "POST", "/api/admin/restart", "", nil, 202).Body.Close()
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
	request(t, f, "GET", "/api/admin/settings", "", nil, 403).Body.Close()
	request(t, f, "POST", "/api/admin/restart", "", nil, 403).Body.Close()
}

func TestRadianceAddressIsSavedOnlyWhenItAnswers(t *testing.T) {
	radiance := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"data":[]}`))
	}))
	defer radiance.Close()
	dead := httptest.NewServer(nil)
	dead.Close()
	dir := t.TempDir()
	db, err := store.Open(t.Context(), filepath.Join(dir, "studio.db"))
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
	settings := &httpapi.Settings{File: file, List: list, Running: file.Values(list, nil), Check: func(config.Config) error { return nil }}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New(radiance.URL, "")}.Handler())
	defer server.Close()
	jar, _ := cookiejar.New(nil)
	f := fixture{url: server.URL, client: &http.Client{Jar: jar, Timeout: 10 * time.Second}, db: db}

	request(t, f, "PUT", "/api/admin/settings/radiance.url", `{"value":"`+dead.URL+`"}`, nil, 400).Body.Close()
	request(t, f, "PUT", "/api/admin/settings/radiance.url", `{"value":"`+radiance.URL+`"}`, nil, 200).Body.Close()
}
