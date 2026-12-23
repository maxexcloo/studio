package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/plugins/shares"
)

// Each service plugin reports whether its service answers; a plugin without one, or one that is
// off, isn't listed.
func TestPluginsHealth(t *testing.T) {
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
	f := pluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "cloud": cloud.Plugin{}, "push": push.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Settings: map[string]any{"url": upstream.URL + "/civitai", "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"cloud":   {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 2}},
			"push":    {Enabled: true},
			"reddit":  {Enabled: true, Settings: map[string]any{"redlib-url": upstream.URL}},
		}, func(s *plugin.Services) { s.DataDir = t.TempDir() })
	type health struct {
		Data []struct {
			Plugin, Detail string
			Healthy        bool
		}
	}
	read := func() health {
		return readJSON[health](t, request(t, f, "GET", "/api/admin/plugins/health", "", nil, 200))
	}
	up := read()
	if len(up.Data) != 2 || up.Data[0].Plugin != "cloud" || up.Data[1].Plugin != "reddit" || !up.Data[0].Healthy || !up.Data[1].Healthy {
		t.Fatalf("answering services read %+v", up.Data)
	}
	down.Store(true)
	for _, p := range read().Data {
		if p.Healthy || p.Detail == "" {
			t.Fatalf("%s reads %+v with its service out", p.Plugin, p)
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
	f := pluginStudio(t, radiance.URL,
		map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}, "push": push.Plugin{}, "reddit": reddit.Plugin{}, "shares": shares.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"cloud":   {Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 2}},
			"mcp":     {},
			"push":    {},
			"reddit":  {Settings: map[string]any{"redlib-url": upstream.URL}},
			"shares":  {},
		})
	for _, path := range []string{"civitai/enums", "cloud/models", "mcp/tokens", "push/key", "reddit/feeds", "shares/media/1"} {
		request(t, f, "GET", "/api/plugins/"+path, "", nil, 404).Body.Close()
	}
	me := readJSON[struct{ EnabledPlugins []string }](t, request(t, f, "GET", "/api/me", "", nil, 200))
	if !slices.Equal(me.EnabledPlugins, []string{"library"}) {
		t.Fatalf("the web app is told %v run", me.EnabledPlugins)
	}
	health := readJSON[struct{ Data []any }](t, request(t, f, "GET", "/api/admin/plugins/health", "", nil, 200))
	if len(health.Data) != 0 || asked.Load() != 0 {
		t.Fatalf("plugins that are off were asked: %v, %d requests", health.Data, asked.Load())
	}
}
