package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestStudioStartsWithoutPluginsMissingTheirKeys(t *testing.T) {
	t.Setenv("CIVITAI_API_TOKEN", "")
	dir := t.TempDir()
	server, listener := loopbackServer(t)
	path := filepath.Join(dir, "studio.yaml")
	if err := os.WriteFile(path, fmt.Appendf(nil, `
server: { host: 127.0.0.1, port: %d, public-url: "%s" }
data-dir: %s
radiance: { url: "http://127.0.0.1:1" }
plugins:
  civitai: { enabled: true, api-key-env: CIVITAI_API_TOKEN }
  cloud: { url: "https://cloud.example.org" }
`, server.Port, server.PublicURL, dir), 0o600); err != nil {
		t.Fatal(err)
	}
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	err = db.Settings.KeepSettings(t.Context(), map[string]json.RawMessage{
		"models.text":           json.RawMessage(`"cloud/text-model"`),
		"plugins.cloud.enabled": json.RawMessage("true"),
	})
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	file, err := config.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	settings := &appsettings.Settings{File: file, List: config.Settings(plugin.SettingTypes(plugins.All))}
	cfg, err := file.Resolve(settings.List, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := checkStored(t.Context(), settings, dir); err == nil || !strings.Contains(err.Error(), "CIVITAI_API_TOKEN is not set") {
		t.Errorf("--check says %v", err)
	}

	ctx, stop := context.WithCancel(t.Context())
	exited := make(chan error, 1)
	go func() { exited <- serve(ctx, cfg, store.Open, settings, listener) }()
	defer func() {
		stop()
		if err := <-exited; err != nil {
			t.Error(err)
		}
	}()
	startup, done := context.WithTimeout(ctx, 60*time.Second)
	defer done()
	if err := ready(startup, server.Address()); err != nil {
		t.Fatal(err)
	}
	request := func(method, path, body string, status int, out any) string {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, method, server.PublicURL+path, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", server.PublicURL)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		if res.StatusCode != status {
			t.Fatalf("%s %s answered %d: %s", method, path, res.StatusCode, raw)
		}
		if out != nil {
			if err := json.Unmarshal(raw, out); err != nil {
				t.Fatal(err)
			}
		}
		return string(raw)
	}
	var me struct{ EnabledPlugins []string }
	request("GET", "/api/me", "", 200, &me)
	if slices.Contains(me.EnabledPlugins, "civitai") || slices.Contains(me.EnabledPlugins, "cloud") || !slices.Contains(me.EnabledPlugins, "taste") {
		t.Errorf("runs %v", me.EnabledPlugins)
	}
	var list []struct {
		Key, Waiting string
		Value        any
		Restart      bool
	}
	// Other settings still save.
	request("PUT", "/api/admin/settings/gallery.archive-unrated-days", `{"value":3}`, 200, &list)
	want := map[string]string{
		"plugins.civitai.enabled": "Off until CIVITAI_API_TOKEN is set",
		"plugins.cloud.enabled":   "Off until STUDIO_CLOUD_API_KEY is set",
	}
	for _, s := range list {
		if s.Waiting != want[s.Key] || want[s.Key] != "" && (s.Value != true || s.Restart) {
			t.Errorf("setting %+v, want %q", s, want[s.Key])
		}
	}
	if got := request("PUT", "/api/admin/settings/plugins.cloud.enabled", `{"value":true}`, 400, nil); !strings.Contains(got, "STUDIO_CLOUD_API_KEY is not set") {
		t.Errorf("turning Cloud on says %s", got)
	}
	// Editing a waiting plugin's URL still validates it, and switching the plugin off succeeds once nothing needs it.
	request("PUT", "/api/admin/settings/plugins.civitai.url", `{"value":"not-a-url"}`, 400, nil)
	request("PUT", "/api/admin/settings/plugins.civitai.url", `{"value":"https://civitai.example.org/api/v1"}`, 200, nil)
	request("PUT", "/api/admin/settings/models.text", `{"value":null}`, 200, nil)
	request("PUT", "/api/admin/settings/plugins.cloud.enabled", `{"value":false}`, 200, nil)

	// The saved choice stands, so the keys bring the still-enabled plugin back.
	t.Setenv("CIVITAI_API_TOKEN", "fixture")
	t.Setenv("STUDIO_CLOUD_API_KEY", "fixture")
	if err := checkStored(t.Context(), settings, dir); err != nil {
		t.Errorf("with the keys, --check says %v", err)
	}
}
