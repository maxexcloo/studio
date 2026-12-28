package httpapi_test

import (
	"context"
	"encoding/binary"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestUploadedLoraIsFilledInAndItsBaseReachesRadiance(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	loras := t.TempDir()
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {loras}, "models": {t.TempDir()}}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); upstream.Close() })
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}},
		map[string]config.Plugin{}, func(s *plugin.Services) {
			s.Agent = agent.NewClient(api.URL, "fixture-key")
		})
	header := `{"__metadata__":{"modelspec.title":"Harbour Ink","modelspec.trigger_phrase":"harbour ink, wet lines"}}`
	weights := string(binary.LittleEndian.AppendUint64(nil, uint64(len(header)))) + header
	apitest.Request(t, f, "PUT", "/api/library/files/loras/harbour.safetensors", weights, nil, 201).Body.Close()

	// The record is filled in from the file's own header soon after the upload lands.
	var e library.Entry
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		res, err := f.Client.Get(f.URL + "/api/library/items/loras/harbour")
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode == 200 {
			if e = apitest.ReadJSON[library.Entry](t, res); e.Version == 2 {
				break
			}
		}
		res.Body.Close()
		if time.Now().After(deadline) {
			t.Fatal("no record for the uploaded LoRA")
		}
	}
	// Each filled field is marked with the value given, so the editor can tell one a person changed since.
	if !strings.Contains(string(e.Data), `"triggers":{"by":"found","value":["harbour ink","wet lines"]}`) {
		t.Fatalf("filled marks: %s", e.Data)
	}
	if e.Name != "Harbour Ink" || !strings.Contains(string(e.Data), `"triggers":["harbour ink","wet lines"]`) || e.Reviewed != nil {
		t.Fatalf("filled record: %s %s %+v", e.Name, e.Data, e.Reviewed)
	}

	// A base model set on the record is written to the file's metadata, where Radiance reads it.
	// Saving keeps it Not Reviewed; marking it records who reviewed it.
	if saved := apitest.ReadJSON[library.Entry](t, apitest.Request(t, f, "PUT", "/api/library/items/loras/harbour",
		`{"name":"Harbour Ink","version":2,"data":{"base":"SDXL"}}`, nil, 200)); saved.Reviewed != nil {
		t.Fatalf("saved without review: %+v", saved.Reviewed)
	}
	if marked := apitest.ReadJSON[library.Entry](t, apitest.Request(t, f, "POST", "/api/library/reviewed/loras/harbour", "", nil, 200)); marked.Reviewed == nil || marked.Reviewed.By == "" {
		t.Fatalf("marked: %+v", marked.Reviewed)
	}
	// A save without review after that, as Chat's or a new file's, leaves it reviewed but Changed.
	if saved := apitest.ReadJSON[library.Entry](t, apitest.Request(t, f, "PUT", "/api/library/items/loras/harbour",
		`{"name":"Harbour Ink","version":3,"data":{"base":"SDXL","strength":0.6}}`, nil, 200)); saved.Reviewed == nil || !saved.Reviewed.Changed {
		t.Fatalf("changed: %+v", saved.Reviewed)
	}
	sidecarFile, err := os.ReadFile(filepath.Join(loras, "harbour.metadata.json"))
	if err != nil || !strings.Contains(string(sidecarFile), `"base_model": "SDXL"`) {
		t.Fatalf("metadata: %s %v", sidecarFile, err)
	}

	// Fill Details then suggests the family the card taking that base belongs to.
	filled := apitest.ReadJSON[library.Filled](t, apitest.Request(t, f, "POST", "/api/library/fill/loras/harbour", "", nil, 200))
	if !slices.Contains(filled.Suggested, "family") || !strings.Contains(string(filled.Entry.Data), `"family":"sdxl"`) ||
		!strings.Contains(string(filled.Entry.Data), `"family":{"by":"suggested","value":"sdxl"}`) {
		t.Fatalf("fill: %+v %s", filled, filled.Entry.Data)
	}
}
