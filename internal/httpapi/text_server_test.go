package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A text server that is down, or still starting with no models, costs its models neither their
// records nor their Uncensored marks, and one gone from its list once it answers is still pruned.
func TestTextServerOutageKeepsItsModelsRecords(t *testing.T) {
	const both, starting = `{"data":[{"id":"text-talker"},{"id":"text-other"}]}`, `{"data":[]}`
	var reply atomic.Value
	reply.Store(both)
	text := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if body := reply.Load().(string); body != "" && r.URL.Path == "/v1/models" {
			_, _ = io.WriteString(w, body)
			return
		}
		http.Error(w, "down", http.StatusServiceUnavailable)
	}))
	t.Cleanup(text.Close)
	rad := httptest.NewServer(radiancefake.WithFleet(&radiancefake.Fleet{}))
	t.Cleanup(rad.Close)
	models := t.TempDir()
	file := filepath.Join(models, "radiance.yaml")
	if err := os.WriteFile(file, []byte("models:\n  fixture-video:\n    model: "+models+"/video.rad\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {models}},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client; s.Radiance.WithTextServer(text.URL, "") })
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/models/text-talker",
		`{"name":"My Talker","uncensored":true,"data":{"kind":"chat"}}`, nil, 201).Body.Close()

	for _, step := range []struct {
		name, reply string
		kept        bool
	}{
		{"up", both, true},
		{"down", "", true},
		{"starting", starting, true},
		{"back", both, true},
		{"without the model", `{"data":[{"id":"text-other"}]}`, false},
	} {
		reply.Store(step.reply)
		apitest.Request(t, f, "GET", "/api/library/fleet", "", nil, 200).Body.Close()
		listed := false
		for _, e := range apitest.ReadJSON[struct {
			Items []struct{ ID string }
		}](t, apitest.Request(t, f, "GET", "/api/library/items/models", "", nil, 200)).Items {
			listed = listed || e.ID == "text-talker"
		}
		restricted, err := f.DB.Models.RestrictedModels(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if listed != step.kept || restricted.Has("text-talker") != step.kept {
			t.Errorf("text server %s: record %v, Uncensored mark %v, want %v", step.name, listed, restricted.Has("text-talker"), step.kept)
		}
	}
}
