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
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestUploadedLoraIsFilledInAndItsBaseReachesRadiance(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string]string{"loras": loras, "models": t.TempDir()}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); upstream.Close() })
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}},
		map[string]config.Plugin{"library": {Enabled: true}}, func(s *plugin.Services) {
			s.Agent = agent.NewClient(api.URL, "fixture-key")
		})
	header := `{"__metadata__":{"modelspec.title":"Harbour Ink","modelspec.trigger_phrase":"harbour ink, wet lines"}}`
	weights := string(binary.LittleEndian.AppendUint64(nil, uint64(len(header)))) + header
	request(t, f, "PUT", "/api/plugins/library/files/loras/harbour.safetensors", weights, nil, 201).Body.Close()

	// The record is filled in from the file's own header as the upload lands.
	var e library.Entry
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		res, err := f.client.Get(f.url + "/api/plugins/library/items/loras/harbour")
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode == 200 {
			e = readJSON[library.Entry](t, res)
			break
		}
		res.Body.Close()
		if time.Now().After(deadline) {
			t.Fatal("no record for the uploaded LoRA")
		}
	}
	if e.Name != "Harbour Ink" || !strings.Contains(string(e.Data), `"triggers":["harbour ink","wet lines"]`) {
		t.Fatalf("filled record: %s %s", e.Name, e.Data)
	}

	// A base model set on the record is written to the file's metadata, where Radiance reads it.
	request(t, f, "PUT", "/api/plugins/library/items/loras/harbour", `{"name":"Harbour Ink","version":1,"data":{"base":"SDXL"}}`, nil, 200).Body.Close()
	sidecarFile, err := os.ReadFile(filepath.Join(loras, "harbour.metadata.json"))
	if err != nil || !strings.Contains(string(sidecarFile), `"base_model": "SDXL"`) {
		t.Fatalf("metadata: %s %v", sidecarFile, err)
	}

	// Fill In Details then suggests the family the card taking that base belongs to.
	filled := readJSON[library.Filled](t, request(t, f, "POST", "/api/plugins/library/fill/loras/harbour", "", nil, 200))
	if !slices.Contains(filled.Suggested, "family") || !strings.Contains(string(filled.Entry.Data), `"family":"sdxl"`) {
		t.Fatalf("fill: %+v %s", filled, filled.Entry.Data)
	}
}
