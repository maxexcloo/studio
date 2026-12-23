package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/push"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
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
