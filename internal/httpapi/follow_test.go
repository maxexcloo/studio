package httpapi_test

import (
	"encoding/binary"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// remoteAgent is studio-agent on another computer, with Radiance's fleet file naming video.rad in
// the first of its two models folders.
type remoteAgent struct {
	client             *agent.Client
	source             string
	fast, slow, config string
	drops              atomic.Int32
}

func newRemoteAgent(t *testing.T) *remoteAgent {
	t.Helper()
	header := `{"__metadata__":{"ss_output_name":"harbour"}}`
	weights := string(binary.LittleEndian.AppendUint64(nil, uint64(len(header)))) + header
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, weights) }))
	r := &remoteAgent{source: source.URL, fast: t.TempDir(), slow: t.TempDir()}
	r.config = filepath.Join(r.fast, "radiance.yaml")
	for name, text := range map[string]string{"radiance.yaml": "models:\n  fixture-video:\n    model: " + r.fast + "/video.rad\n", "video.rad": "weights"} {
		if err := os.WriteFile(filepath.Join(r.fast, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	server, err := agent.New(t.Context(), agent.Config{Key: "fixture-key", MaxBytes: 1 << 20, Fleet: r.config,
		Directories: map[string][]string{"loras": {t.TempDir()}, "models": {r.fast, r.slow}}, Sources: []agent.Source{{Origin: source.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	inner := httptest.NewServer(server.Handler())
	to, _ := url.Parse(inner.URL)
	proxy := httputil.NewSingleHostReverseProxy(to)
	// The connection drops once under each thing Studio follows, and once as it finishes a move.
	var dropped sync.Map
	outer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if ending := path.Base(req.URL.Path); ending == "events" || ending == "finish" {
			if _, again := dropped.LoadOrStore(req.URL.Path, true); !again {
				r.drops.Add(1)
				panic(http.ErrAbortHandler)
			}
		}
		proxy.ServeHTTP(w, req)
	}))
	t.Cleanup(func() { outer.Close(); inner.CloseClientConnections(); inner.Close(); source.Close() })
	r.client = agent.NewClient(outer.URL, "fixture-key")
	return r
}

func (r *remoteAgent) studio(t *testing.T, dir string) apitest.Fixture {
	t.Helper()
	rad := httptest.NewServer(radiancefake.WithFleet(&radiancefake.Fleet{}))
	t.Cleanup(rad.Close)
	return apitest.PluginStudioIn(t, dir, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = r.client })
}

func eventually(t *testing.T, what string, met func() bool) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); !met(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("never happened: %s", what)
		}
	}
}

func recorded(t *testing.T, f apitest.Fixture, kind, id string) bool {
	t.Helper()
	res, err := f.Client.Get(f.URL + "/api/library/items/" + kind + "/" + id)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	return res.StatusCode == http.StatusOK
}

func exists(parts ...string) bool {
	_, err := os.Stat(filepath.Join(parts...))
	return err == nil
}

// A move, a LoRA and a model are each put to use although the connection to studio-agent dropped.
func TestDownloadsFinishAfterTheirStreamDrops(t *testing.T) {
	t.Parallel()
	r := newRemoteAgent(t)
	f := r.studio(t, t.TempDir())
	apitest.Request(t, f, "POST", "/api/library/moves", `{"name":"video.rad","to":"`+r.slow+`"}`, nil, 202).Body.Close()
	eventually(t, "the moved file's old copy goes", func() bool { return !exists(r.fast, "video.rad") })
	if text, _ := os.ReadFile(r.config); !exists(r.slow, "video.rad") || !strings.Contains(string(text), r.slow+"/video.rad") {
		t.Fatalf("Radiance names the wrong copy:\n%s", text)
	}
	for _, body := range []string{`{"url":"%s/harbour.safetensors","directory":"loras"}`, `{"url":"%s/tides.safetensors","directory":"models"}`} {
		apitest.Request(t, f, "POST", "/api/library/files", fmt.Sprintf(body, r.source), nil, 202).Body.Close()
	}
	eventually(t, "the LoRA is recorded", func() bool { return recorded(t, f, "loras", "harbour") })
	eventually(t, "the model joins Radiance", func() bool { return recorded(t, f, "models", "tides") })
	if r.drops.Load() != 4 {
		t.Errorf("%d connections dropped, want 4", r.drops.Load())
	}
}

// What landed while Studio was away is put to use as it starts, but not what a person has since removed.
func TestStudioPutsToUseWhatLandedWhileItWasAway(t *testing.T) {
	t.Parallel()
	r := newRemoteAgent(t)
	dir := t.TempDir()
	land := func(name string) {
		t.Helper()
		if _, err := r.client.Start(t.Context(), agent.Request{URL: r.source + "/" + name, Directory: "loras", Name: name}); err != nil {
			t.Fatal(err)
		}
		eventually(t, name+" lands", func() bool {
			listing, err := r.client.List(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			for _, d := range listing.Downloads {
				if d.Name == name {
					return d.State == agent.Done
				}
			}
			return false
		})
	}
	land("harbour.safetensors")
	f := r.studio(t, dir)
	eventually(t, "the LoRA is recorded", func() bool { return recorded(t, f, "loras", "harbour") })
	eventually(t, "the LoRA's record is filled in", func() bool {
		return apitest.ReadJSON[records.Entry](t, apitest.Request(t, f, "GET", "/api/library/items/loras/harbour", "", nil, 200)).Version == 2
	})
	apitest.Request(t, f, "DELETE", "/api/library/items/loras/harbour?version=2", "", nil, 200).Body.Close()
	f.Stop()
	f.DB.Close()
	land("tides.safetensors")
	f = r.studio(t, dir)
	eventually(t, "the next LoRA is recorded", func() bool { return recorded(t, f, "loras", "tides") })
	if recorded(t, f, "loras", "harbour") {
		t.Error("a LoRA record someone deleted came back")
	}
}

// A model that lands while Radiance is too busy to reload joins it once Radiance is free.
func TestAModelJoinsRadianceOnceItIsFree(t *testing.T) {
	t.Parallel()
	r := newRemoteAgent(t)
	fleet := &radiancefake.Fleet{}
	fleet.Refuse("reload refused: Radiance is busy")
	rad := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(rad.Close)
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = r.client })
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/library/files", `{"url":"`+r.source+`/tides.safetensors","directory":"models"}`, nil, 202).Body.Close()
	// Activity hears the file landed before Radiance takes it.
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "library.download" && strings.Contains(string(ev.Data), `"state":"done"`)
	})
	if recorded(t, f, "models", "tides") {
		t.Fatal("the model joined a busy Radiance")
	}
	time.Sleep(500 * time.Millisecond)
	fleet.Refuse("")
	eventually(t, "the model joins Radiance", func() bool { return recorded(t, f, "models", "tides") })
}

// A LoRA's record goes though its file can't, and the answer says so.
func TestDeletingALoRAWhoseFileStaysSaysSo(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte("{}"))
	}))
	t.Cleanup(server.Close)
	f := (&remoteAgent{client: agent.NewClient(server.URL, "fixture-key")}).studio(t, t.TempDir())
	apitest.Request(t, f, "PUT", "/api/library/items/loras/harbour", `{"name":"Harbour","data":{}}`, nil, 201).Body.Close()
	answer := apitest.ReadJSON[struct{ Warning string }](t, apitest.Request(t, f, "DELETE", "/api/library/items/loras/harbour?version=1", "", nil, 200))
	if answer.Warning == "" || recorded(t, f, "loras", "harbour") {
		t.Errorf("deleting it answered %+v, recorded %v", answer, recorded(t, f, "loras", "harbour"))
	}
}
