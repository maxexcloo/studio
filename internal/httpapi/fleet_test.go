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
	"github.com/maxexcloo/studio/internal/library/records"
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
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {models}},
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
	if err := f.DB.Models.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"gone-model": json.RawMessage(`{"image_generation":true}`)}); err != nil {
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
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {models}},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client })

	apitest.Request(t, f, "PUT", "/api/library/files/models/harbour.rad", "weights", nil, 201).Body.Close()
	var e records.Entry
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		res, err := f.Client.Get(f.URL + "/api/library/items/models/harbour")
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode == 200 {
			e = apitest.ReadJSON[records.Entry](t, res)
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

func TestRadianceConfigEditAndReload(t *testing.T) {
	t.Parallel()
	fleet := &radiancefake.Fleet{}
	rad := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(rad.Close)
	models := t.TempDir()
	file := filepath.Join(models, "radiance.yaml")
	original := "# Fleet config.\nmodels:\n  fixture-video:\n    model: " + models + "/video.rad\n"
	if err := os.WriteFile(file, []byte(original), 0o644); err != nil {
		t.Fatal(err)
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {models}},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client })

	cfg := apitest.ReadJSON[agent.FleetConfig](t, apitest.Request(t, f, "GET", "/api/library/fleet/config", "", nil, 200))
	if cfg.Text != original || cfg.Version == "" {
		t.Fatalf("config: %+v", cfg)
	}

	// Optimistic concurrency rejects stale versions before touching disk or Radiance.
	staleBody, _ := json.Marshal(map[string]string{"version": "stale", "text": original})
	apitest.Request(t, f, "PUT", "/api/library/fleet/config", string(staleBody), nil, 412).Body.Close()

	// Invalid YAML is refused before calling Radiance or touching disk.
	invalidYAML, _ := json.Marshal(map[string]string{"version": cfg.Version, "text": "models:\n  bad: [\n"})
	apitest.Request(t, f, "PUT", "/api/library/fleet/config", string(invalidYAML), nil, 400).Body.Close()

	// Radiance's /admin/reload/check refusal returns Radiance's exact message and never overwrites radiance.yaml.
	fleet.Refuse("unknown key foo")
	candidate := original + "foo: bar\n"
	refusedBody, _ := json.Marshal(map[string]string{"version": cfg.Version, "text": candidate})
	problem := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, f, "PUT", "/api/library/fleet/config", string(refusedBody), nil, 400))
	if !strings.Contains(problem.Error, "unknown key foo") {
		t.Fatalf("expected Radiance error message, got %q", problem.Error)
	}
	if raw, _ := os.ReadFile(file); string(raw) != original {
		t.Fatalf("refused config overwrote disk:\n%s", raw)
	}
	if _, reloads := fleet.Admin(); reloads != 0 {
		t.Fatalf("expected 0 reloads after refusal, got %d", reloads)
	}

	// Valid config saves atomically and hot-reloads Radiance.
	fleet.Refuse("")
	updated := original + "  fixture-heavy:\n    model: " + models + "/heavy.rad\n"
	saveBody, _ := json.Marshal(map[string]string{"version": cfg.Version, "text": updated})
	saved := apitest.ReadJSON[agent.FleetConfig](t, apitest.Request(t, f, "PUT", "/api/library/fleet/config", string(saveBody), nil, 200))
	if saved.Text != updated || saved.Version == cfg.Version {
		t.Fatalf("saved config: %+v", saved)
	}
	if raw, _ := os.ReadFile(file); string(raw) != updated {
		t.Fatalf("file on disk:\n%s", raw)
	}
	if _, reloads := fleet.Admin(); reloads != 1 {
		t.Fatalf("expected 1 reload after save, got %d", reloads)
	}

	// Standalone reload endpoint triggers Radiance /admin/reload and propagates refusals.
	apitest.Request(t, f, "POST", "/api/library/radiance/reload", "", nil, 204).Body.Close()
	if _, reloads := fleet.Admin(); reloads != 2 {
		t.Fatalf("expected 2 reloads, got %d", reloads)
	}
	fleet.Refuse("disk unreadable")
	reloadErr := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, f, "POST", "/api/library/radiance/reload", "", nil, 400))
	if !strings.Contains(reloadErr.Error, "disk unreadable") {
		t.Fatalf("expected reload refusal, got %q", reloadErr.Error)
	}

	// Without studio-agent, config routes return 503 while admin reload still works.
	fleet.Refuse("")
	noAgent := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{})
	apitest.Request(t, noAgent, "GET", "/api/library/fleet/config", "", nil, 503).Body.Close()
	apitest.Request(t, noAgent, "PUT", "/api/library/fleet/config", string(saveBody), nil, 503).Body.Close()
	apitest.Request(t, noAgent, "POST", "/api/library/radiance/reload", "", nil, 204).Body.Close()
}

// Moving a model to another disk takes its fleet entry with it once Radiance accepts the new file,
// and leaves everything where it was when Radiance refuses.
func TestMoveModelToAnotherDisk(t *testing.T) {
	t.Parallel()
	fleet := &radiancefake.Fleet{}
	rad := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(rad.Close)
	fast, slow := t.TempDir(), t.TempDir()
	file := filepath.Join(fast, "radiance.yaml")
	for name, text := range map[string]string{"radiance.yaml": "models:\n  fixture-video:\n    model: " + fast + "/video.rad\n", "video.rad": "weights"} {
		if err := os.WriteFile(filepath.Join(fast, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {fast, slow}},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client })
	move := func() agent.Download {
		d := apitest.ReadJSON[agent.Download](t, apitest.Request(t, f, "POST", "/api/library/moves", `{"name":"video.rad","to":"`+slow+`"}`, nil, 202))
		if err := client.Follow(t.Context(), d.ID, func(state agent.Download) { d = state }); err != nil {
			t.Fatal(err)
		}
		return d
	}
	at := func() (string, bool, bool) {
		raw, _ := os.ReadFile(file)
		_, inFast := os.Stat(filepath.Join(fast, "video.rad"))
		_, inSlow := os.Stat(filepath.Join(slow, "video.rad"))
		return string(raw), inFast == nil, inSlow == nil
	}

	fleet.Refuse("bad entry")
	d := move()
	if text, inFast, inSlow := at(); d.State != agent.Failed || !inFast || inSlow || !strings.Contains(text, fast+"/video.rad") {
		t.Fatalf("after a refusal: %+v, fast %v, slow %v\n%s", d, inFast, inSlow, text)
	}

	fleet.Refuse("")
	d = move()
	_, reloads := fleet.Admin()
	if text, inFast, inSlow := at(); d.State != agent.Done || inFast || !inSlow || !strings.Contains(text, slow+"/video.rad") || reloads != 1 {
		t.Fatalf("after moving: %+v, fast %v, slow %v, %d reloads\n%s", d, inFast, inSlow, reloads, text)
	}
	listing := apitest.ReadJSON[struct {
		Files []struct {
			Name, ModelDir string
			Orphaned       bool
		}
		ModelDirs []string
	}](t, apitest.Request(t, f, "GET", "/api/library/files", "", nil, 200))
	if len(listing.Files) != 1 || listing.Files[0].ModelDir != slow || listing.Files[0].Orphaned || !slices.Equal(listing.ModelDirs, []string{fast, slow}) {
		t.Fatalf("listing: %+v", listing)
	}
}

// A fleet file changed without Radiance loading it reads as stale until a reload takes: a rename
// Radiance refused to follow, or an edit made outside Studio.
func TestFleetIsStaleUntilRadianceLoadsIt(t *testing.T) {
	t.Parallel()
	fleet := &radiancefake.Fleet{}
	rad := httptest.NewServer(radiancefake.WithFleet(fleet))
	t.Cleanup(rad.Close)
	models := t.TempDir()
	file := filepath.Join(models, "radiance.yaml")
	text := "models:\n  fixture-video:\n    model: " + models + "/video.rad\n"
	for name, text := range map[string]string{"radiance.yaml": text, "video.rad": "weights"} {
		if err := os.WriteFile(filepath.Join(models, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string][]string{"loras": {t.TempDir()}, "models": {models}},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := apitest.PluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{},
		func(s *plugin.Services) { s.Agent = client })
	want := func(when string, stale bool) {
		t.Helper()
		if got := apitest.ReadJSON[struct{ Stale bool }](t, apitest.Request(t, f, "GET", "/api/library/fleet", "", nil, 200)).Stale; got != stale {
			t.Fatalf("%s: stale = %v", when, got)
		}
	}
	want("at first", false)

	fleet.Refuse("model 'fixture-video' is busy")
	apitest.Request(t, f, "PATCH", "/api/library/files/models/video.rad", `{"name":"renamed.rad"}`, nil, 200).Body.Close()
	want("after a rename Radiance didn't follow", true)
	apitest.Request(t, f, "POST", "/api/library/radiance/reload", "", nil, 400).Body.Close()
	want("after a refused reload", true)
	fleet.Refuse("")
	apitest.Request(t, f, "POST", "/api/library/radiance/reload", "", nil, 204).Body.Close()
	want("after a reload", false)

	if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	want("after an edit outside Studio", true)
}
