package monitoring_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/plugins/shares"
)

// Each outside service Studio and its running plugins reach reports whether it answers; a plugin
// that is off isn't asked.
func TestConnections(t *testing.T) {
	t.Parallel()
	var down atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down.Load() {
			http.Error(w, "out", 503)
			return
		}
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[]}`)
		case "/civitai/enums", "/settings":
			io.WriteString(w, `{}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "cloud": cloud.Plugin{}, "push": push.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Settings: map[string]any{"url": upstream.URL + "/civitai", "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"cloud":   {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
			"push":    {Enabled: true},
			"reddit":  {Enabled: true, Settings: map[string]any{"redlib-url": upstream.URL}},
		}, func(s *plugin.Services) { s.DataDir = t.TempDir() })
	type list struct {
		Data []struct{ ID, Name, Plugin string }
	}
	type health struct {
		Data []struct {
			ID, Detail string
			Healthy    bool
		}
	}
	listed := apitest.ReadJSON[list](t, apitest.Request(t, f, "GET", "/api/admin/connections", "", nil, 200))
	var plugins []string
	for _, c := range listed.Data {
		plugins = append(plugins, c.Plugin)
		if !slices.Contains([]string{"Cloud", "Radiance", "Reddit"}, c.Name) {
			t.Fatalf("a service should go by its own name, not %+v", c)
		}
	}
	if slices.Sort(plugins); !slices.Equal(plugins, []string{"", "cloud", "reddit"}) {
		t.Fatalf("Radiance, Cloud and Reddit should be listed, not %v", plugins)
	}
	read := func() health {
		return apitest.ReadJSON[health](t, apitest.Request(t, f, "GET", "/api/admin/connections/health", "", nil, 200))
	}
	if up := read(); len(up.Data) != 3 || slices.ContainsFunc(up.Data, func(c struct {
		ID, Detail string
		Healthy    bool
	}) bool {
		return !c.Healthy
	}) {
		t.Fatalf("answering services read %+v", up.Data)
	}
	id := listed.Data[0].ID
	if one := apitest.ReadJSON[health](t, apitest.Request(t, f, "GET", "/api/admin/connections/health?id="+id, "", nil, 200)); len(one.Data) != 1 || one.Data[0].ID != id {
		t.Fatalf("testing %s alone read %+v", id, one.Data)
	}
	apitest.Request(t, f, "GET", "/api/admin/connections/health?id=gone", "", nil, 404).Body.Close()
	down.Store(true)
	for _, c := range read().Data {
		if c.Healthy || c.Detail == "" {
			t.Fatalf("%s reads %+v with its service out", c.ID, c)
		}
	}
}

// A service plugin that is off serves no route, isn't named to the web app and is never asked for
// its service, though its settings stay in the file.
func TestServicePluginsOffAddNothing(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked.Add(1) }))
	defer upstream.Close()
	radiance := httptest.NewServer(http.NotFoundHandler())
	defer radiance.Close()
	f := apitest.PluginStudio(t, radiance.URL,
		map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}, "push": push.Plugin{}, "reddit": reddit.Plugin{}, "shares": shares.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"cloud":   {Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
			"mcp":     {},
			"push":    {},
			"reddit":  {Settings: map[string]any{"redlib-url": upstream.URL}},
			"shares":  {},
		})
	for _, path := range []string{"civitai/enums", "cloud/models", "mcp/tokens", "push/key", "reddit/feeds", "shares/media/1"} {
		apitest.Request(t, f, "GET", "/api/plugins/"+path, "", nil, 404).Body.Close()
	}
	me := apitest.ReadJSON[struct{ EnabledPlugins []string }](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	if len(me.EnabledPlugins) != 0 {
		t.Fatalf("the web app is told %v run", me.EnabledPlugins)
	}
	apitest.Request(t, f, "GET", "/api/admin/connections/health", "", nil, 200).Body.Close()
	listed := apitest.ReadJSON[struct{ Data []struct{ Plugin string } }](t, apitest.Request(t, f, "GET", "/api/admin/connections", "", nil, 200))
	if len(listed.Data) != 1 || listed.Data[0].Plugin != "" || asked.Load() != 0 {
		t.Fatalf("plugins that are off were asked: %v, %d requests", listed.Data, asked.Load())
	}
}

func TestConnectionsIncludesSeparateTextServer(t *testing.T) {
	t.Parallel()
	var textDown atomic.Bool
	mediaServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[]}`)
			return
		}
		http.NotFound(w, r)
	}))
	defer mediaServer.Close()
	textServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if textDown.Load() {
			http.Error(w, "down", 503)
			return
		}
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"qwen"}]}`)
			return
		}
		http.NotFound(w, r)
	}))
	defer textServer.Close()

	f := apitest.PluginStudio(t, mediaServer.URL, map[string]plugin.Plugin{}, map[string]config.Plugin{}, func(s *plugin.Services) {
		s.Radiance.WithTextServer(textServer.URL, "")
	})
	type conn struct {
		ID, Name, URL, Uses, Variable string
	}
	listed := apitest.ReadJSON[struct{ Data []conn }](t, apitest.Request(t, f, "GET", "/api/admin/connections", "", nil, 200))
	if len(listed.Data) != 2 {
		t.Fatalf("expected 2 Radiance connections, got %+v", listed.Data)
	}
	if listed.Data[1].Name != "Radiance" || listed.Data[1].Uses != "Text & Embedding Server" || listed.Data[1].URL != textServer.URL || listed.Data[1].Variable != "STUDIO_RADIANCE_TEXT_API_KEY" {
		t.Fatalf("text server connection = %+v", listed.Data[1])
	}
	type healthRow struct {
		ID      string
		Healthy bool
		Detail  string
	}
	up := apitest.ReadJSON[struct{ Data []healthRow }](t, apitest.Request(t, f, "GET", "/api/admin/connections/health", "", nil, 200))
	if len(up.Data) != 2 || !up.Data[0].Healthy || !up.Data[1].Healthy {
		t.Fatalf("healthy connections = %+v", up.Data)
	}
	textDown.Store(true)
	degraded := apitest.ReadJSON[struct{ Data []healthRow }](t, apitest.Request(t, f, "GET", "/api/admin/connections/health", "", nil, 200))
	if !degraded.Data[0].Healthy || degraded.Data[1].Healthy || degraded.Data[1].Detail == "" {
		t.Fatalf("with text server down, health = %+v", degraded.Data)
	}
}
