package civitai_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A run whose LoRA isn't installed waits for it, then queues with it; one whose LoRA fails says so.
func TestARunQueuesOnceItsLorasInstall(t *testing.T) {
	t.Parallel()
	land := make(chan struct{})
	site := httptest.NewUnstartedServer(nil)
	site.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		version := func(id, name string) {
			io.WriteString(w, `{"id":`+id+`,"modelId":4`+id+`,"model":{"name":"`+name+`","type":"LORA","nsfw":false},"files":[
				{"id":1,"name":"`+name+`.safetensors","type":"Model","primary":true,"downloadUrl":"http://`+r.Host+`/api/download/models/`+id+`"}]}`)
		}
		switch r.URL.Path {
		case "/api/v1/model-versions/38":
			version("38", "harbour")
		case "/api/v1/model-versions/39":
			version("39", "missing")
		case "/api/download/models/38":
			<-land
			io.WriteString(w, "weights")
		default:
			http.NotFound(w, r)
		}
	})
	site.Start()
	ctx, cancel := context.WithCancel(t.Context())
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {t.TempDir()}, "models": {t.TempDir()}}, Sources: []agent.Source{{Origin: site.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	api, radiance := httptest.NewServer(sidecar.Handler()), httptest.NewServer(radiancefake.New())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); radiance.Close(); site.Close() })
	f := apitest.PluginStudio(t, radiance.URL, map[string]plugin.Plugin{"civitai": civitai.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": site.URL + "/api/v1", "api-key-env": "STUDIO_TEST_CIVITAI"}}},
		func(s *plugin.Services) { s.Agent = agent.NewClient(api.URL, "fixture-key") })
	events := apitest.Stream(t, f, "")
	changed := func() {
		t.Helper()
		apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "civitai.runs.changed" })
	}
	const runs = "/api/plugins/civitai/runs"
	type list struct {
		Items []struct {
			ID    int64
			Loras []string
			Error string
		}
	}
	form := func(prompt, version string) string {
		return `{"media":9,"kind":"image","model":"` + radiancefake.ImageModel + `","request":{"prompt":"` + prompt + `","count":1},"loras":[{"version":` + version + `,"strength":0.8}]}`
	}
	// One the model refuses downloads nothing.
	apitest.Request(t, f, "POST", runs, form("", "38"), nil, 400).Body.Close()
	waiting := apitest.ReadJSON[list](t, apitest.Request(t, f, "POST", runs, form("a heron", "38"), nil, 202))
	if len(waiting.Items) != 1 || waiting.Items[0].Loras[0] != "harbour" || waiting.Items[0].Error != "" {
		t.Fatalf("waiting: %+v", waiting)
	}
	close(land)
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return strings.HasPrefix(ev.Kind, "job.") && bytes.Contains(ev.Data, []byte("harbour"))
	})
	changed()
	if left := apitest.ReadJSON[list](t, apitest.Request(t, f, "GET", runs, "", nil, 200)); len(left.Items) != 0 {
		t.Fatalf("left after queueing: %+v", left)
	}

	apitest.Request(t, f, "POST", runs, form("a heron", "39"), nil, 202).Body.Close()
	changed()
	changed()
	failed := apitest.ReadJSON[list](t, apitest.Request(t, f, "GET", runs, "", nil, 200))
	if len(failed.Items) != 1 || failed.Items[0].Error != "missing didn't install" {
		t.Fatalf("failed: %+v", failed)
	}
}
