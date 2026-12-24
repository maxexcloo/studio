package httpapi_test

import (
	"encoding/json"
	"maps"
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

// Radiance control runs through Radiance's admin API, and fleet edits through studio-agent, with
// Radiance's check before and its reload after, the old file back when the reload is refused.
func TestRadianceControlAndFleetEdits(t *testing.T) {
	fleet := &radiancefake.Fleet{}
	rad := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(rad.Close)
	models := t.TempDir()
	file := filepath.Join(models, "radiance.yaml")
	original := "models:\n  fixture-heavy:\n    model: " + models + "/video.rad\n  fixture-video:\n    model: " + models + "/.v2/video.rad\n"
	if err := os.Mkdir(filepath.Join(models, ".v2"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"radiance.yaml": original, "video.rad": "weights", "new.rad": "weights",
		".v2/video.rad": "weights", ".v2/stray.rad": "weights"} {
		if err := os.WriteFile(filepath.Join(models, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string]string{"loras": t.TempDir(), "models": models},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client })

	apitest.Request(t, f, "POST", "/api/library/radiance/models/fixture-video/load", "", nil, 204).Body.Close()
	apitest.Request(t, f, "POST", "/api/library/radiance/models/fixture-video/explode", "", nil, 404).Body.Close()
	if actions, _ := fleet.Admin(); !slices.Equal(actions, []string{"fixture-video/load"}) {
		t.Fatalf("Radiance saw %v", actions)
	}

	type view struct {
		Version string
		Models  []struct{ Name, State, Problem string }
	}
	// Reading the fleet drops the record of a Radiance model gone from it, but not one Radiance
	// still lists nor one Radiance never listed, such as a Cloud model's.
	if err := f.DB.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"gone-model": json.RawMessage(`{"image_generation":true}`)}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"gone-model", "fixture-parked", "grok-imagine-image"} {
		apitest.Request(t, f, "PUT", "/api/library/items/models/"+id, `{"name":"Kept","data":{"kind":"image"}}`, nil, 201).Body.Close()
	}
	current := apitest.ReadJSON[view](t, apitest.Request(t, f, "GET", "/api/library/fleet", "", nil, 200))
	ids := []string{}
	for _, e := range apitest.ReadJSON[struct{ Items []struct{ ID string } }](t, apitest.Request(t, f, "GET", "/api/library/items/models", "", nil, 200)).Items {
		ids = append(ids, e.ID)
	}
	if slices.Contains(ids, "gone-model") || !slices.Contains(ids, "fixture-parked") || !slices.Contains(ids, "grok-imagine-image") {
		t.Fatalf("records after a fleet read: %v", ids)
	}
	// A model file no fleet entry loads is orphaned, at the top of the folder or nested in it.
	files := apitest.ReadJSON[struct {
		Files []struct {
			Name, Item string
			Orphaned   bool
		}
	}](t, apitest.Request(t, f, "GET", "/api/library/files", "", nil, 200))
	orphaned, items := map[string]bool{}, map[string]string{}
	for _, file := range files.Files {
		orphaned[file.Name], items[file.Name] = file.Orphaned, file.Item
	}
	if !maps.Equal(orphaned, map[string]bool{".v2/stray.rad": true, ".v2/video.rad": false, "new.rad": true, "video.rad": false}) {
		t.Fatalf("files: %+v", files.Files)
	}
	// A file names the Library model it holds, and a stray one none.
	if items[".v2/video.rad"] != "fixture-video" || items["new.rad"] != "" {
		t.Fatalf("files' models: %v", items)
	}
	if len(current.Models) != 2 || current.Models[0].Problem != "Model files missing" || current.Models[1].State != "cold" {
		t.Fatalf("fleet: %+v", current)
	}
	add := `{"version":"` + current.Version + `","model":"` + models + `/new.rad","tp":1,"metadata":{"family":"flux"}}`
	added := apitest.ReadJSON[view](t, apitest.Request(t, f, "PUT", "/api/library/fleet/models/new-model", add, nil, 200))
	if _, reloads := fleet.Admin(); len(added.Models) != 3 || reloads != 1 {
		t.Fatalf("added %+v after %d reloads", added, reloads)
	}

	// Radiance's check refuses before anything is written.
	fleet.Refuse("bad entry")
	edit := `{"version":"` + added.Version + `","model":"` + models + `/new.rad","pin":true}`
	apitest.Request(t, f, "PUT", "/api/library/fleet/models/new-model", edit, nil, 400).Body.Close()
	raw, _ := os.ReadFile(file)
	if strings.Contains(string(raw), "pin") || !strings.Contains(string(raw), "new-model") {
		t.Fatalf("the refused edit stayed:\n%s", raw)
	}
}

func TestUploadedModelJoinsRadianceNotReviewed(t *testing.T) {
	t.Parallel()
	rad := httptest.NewServer(radiancefake.WithFleet(&radiancefake.Fleet{}))
	t.Cleanup(rad.Close)
	models := t.TempDir()
	file := filepath.Join(models, "radiance.yaml")
	if err := os.WriteFile(file, []byte("models:\n  fixture-video:\n    model: "+models+"/video.rad\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string]string{"loras": t.TempDir(), "models": models},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client })

	apitest.Request(t, f, "PUT", "/api/library/files/models/harbour.rad", "weights", nil, 201).Body.Close()
	var e library.Entry
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		res, err := f.Client.Get(f.URL + "/api/library/items/models/harbour")
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode == 200 {
			e = apitest.ReadJSON[library.Entry](t, res)
			break
		}
		res.Body.Close()
		if time.Now().After(deadline) {
			t.Fatal("no record for the uploaded model")
		}
	}
	if e.Reviewed != nil {
		t.Fatalf("a model that joins by itself starts Not Reviewed: %+v", e.Reviewed)
	}
	text, err := os.ReadFile(file)
	if err != nil || !strings.Contains(string(text), "harbour:\n    model: "+models+"/harbour.rad") || !strings.Contains(string(text), "fixture-video:") {
		t.Fatalf("fleet file: %s %v", text, err)
	}
}
