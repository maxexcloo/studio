package civitai_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library/records"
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

// A run takes a LoRA that has just landed, although its record still waits for the text model.
func TestASecondRunTakesALoraThatJustLanded(t *testing.T) {
	t.Parallel()
	header := `{"__metadata__":{"ss_output_name":"harbour"}}`
	weights := string(binary.LittleEndian.AppendUint64(nil, uint64(len(header)))) + header
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/model-versions/38":
			io.WriteString(w, `{"id":38,"modelId":438,"model":{"name":"Harbour Ink","type":"LORA","nsfw":true},"files":[
				{"id":1,"name":"harbour.safetensors","type":"Model","primary":true,"downloadUrl":"http://`+r.Host+`/api/download/models/38"}]}`)
		case "/api/download/models/38":
			io.WriteString(w, weights)
		default:
			http.NotFound(w, r)
		}
	}))
	ctx, cancel := context.WithCancel(t.Context())
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {t.TempDir()}, "models": {t.TempDir()}}, Sources: []agent.Source{{Origin: site.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	asked, fake := make(chan struct{}, 10), radiancefake.New()
	radiance := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/chat/completions") {
			// A connection's end shows only once its request is read.
			_, _ = io.Copy(io.Discard, r.Body)
			asked <- struct{}{}
			<-r.Context().Done()
			return
		}
		fake.ServeHTTP(w, r)
	}))
	api := httptest.NewServer(sidecar.Handler())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); radiance.Close(); site.Close() })
	f := apitest.PluginStudio(t, radiance.URL, map[string]plugin.Plugin{"civitai": civitai.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": site.URL + "/api/v1", "api-key-env": "STUDIO_TEST_CIVITAI"}}},
		func(s *plugin.Services) { s.Agent = agent.NewClient(api.URL, "fixture-key") })
	run := func(prompt string) {
		t.Helper()
		apitest.Request(t, f, "POST", "/api/plugins/civitai/runs", `{"media":9,"kind":"image","model":"`+radiancefake.ImageModel+
			`","request":{"prompt":"`+prompt+`","count":1},"loras":[{"version":38,"strength":0.8}]}`, nil, 202).Body.Close()
	}
	run("a heron")
	select {
	case <-asked:
	case <-time.After(20 * time.Second):
		t.Fatal("the text model was never asked")
	}
	bare := apitest.ReadJSON[records.Entry](t, apitest.Request(t, f, "GET", "/api/library/items/loras/harbour", "", nil, 200))
	if bare.Name != "Harbour Ink" || !bare.Uncensored || !strings.Contains(string(bare.Data), `"versionId":38`) {
		t.Errorf("the bare record: %+v %s", bare, bare.Data)
	}
	run("two herons")
	// Even one whose record someone deleted is known by what lies beside its file.
	apitest.Request(t, f, "DELETE", "/api/library/items/loras/harbour?version=1", "", nil, 204).Body.Close()
	run("three herons")
}
