package httpapi_test

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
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
	original := "models:\n  fixture-video:\n    model: " + models + "/video.rad\n"
	for name, text := range map[string]string{"radiance.yaml": original, "video.rad": "weights", "new.rad": "weights"} {
		if err := os.WriteFile(filepath.Join(models, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	client, err := agent.Start(t.Context(), agent.Config{Directories: map[string]string{"loras": t.TempDir(), "models": models},
		Fleet: file, MaxBytes: agent.MaxBytes})
	if err != nil {
		t.Fatal(err)
	}
	f := pluginStudio(t, rad.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{"library": {Enabled: true}},
		func(s *plugin.Services) { s.Agent = client })

	request(t, f, "POST", "/api/plugins/library/radiance/models/fixture-video/load", "", nil, 204).Body.Close()
	request(t, f, "POST", "/api/plugins/library/radiance/models/fixture-video/explode", "", nil, 404).Body.Close()
	if actions, _ := fleet.Admin(); !slices.Equal(actions, []string{"fixture-video/load"}) {
		t.Fatalf("Radiance saw %v", actions)
	}

	type view struct {
		Version string
		Models  []struct{ Name, State string }
	}
	current := readJSON[view](t, request(t, f, "GET", "/api/plugins/library/fleet", "", nil, 200))
	if len(current.Models) != 1 || current.Models[0].State != "cold" {
		t.Fatalf("fleet: %+v", current)
	}
	add := `{"version":"` + current.Version + `","model":"` + models + `/new.rad","tp":1,"metadata":{"family":"flux"}}`
	added := readJSON[view](t, request(t, f, "PUT", "/api/plugins/library/fleet/models/new-model", add, nil, 200))
	if _, reloads := fleet.Admin(); len(added.Models) != 2 || reloads != 1 {
		t.Fatalf("added %+v after %d reloads", added, reloads)
	}

	// Radiance's check refuses before anything is written.
	fleet.Refuse("bad entry")
	edit := `{"version":"` + added.Version + `","model":"` + models + `/new.rad","pin":true}`
	request(t, f, "PUT", "/api/plugins/library/fleet/models/new-model", edit, nil, 400).Body.Close()
	// A Radiance without the check refuses the reload, and the file goes back.
	fleet.NoCheck()
	request(t, f, "PUT", "/api/plugins/library/fleet/models/new-model", edit, nil, 400).Body.Close()
	raw, _ := os.ReadFile(file)
	if strings.Contains(string(raw), "pin") || !strings.Contains(string(raw), "new-model") {
		t.Fatalf("the refused edit stayed:\n%s", raw)
	}
}
