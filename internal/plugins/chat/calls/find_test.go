package calls

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

// Past a handful of connected tools, a search offers the ones that match.
func TestChatFindsConnectedTools(t *testing.T) {
	t.Parallel()
	tools := map[string]plugin.Tool{"home__light_on": {Description: "Turn a light on."}}
	for i := range fewTools {
		tools[fmt.Sprintf("home__sensor_%d", i)] = plugin.Tool{Description: "Read a sensor."}
	}
	var found []string
	got, _ := json.Marshal(find(tools, `{"query":"turn on the light"}`, &found))
	if !slices.Equal(found, []string{"home__light_on"}) || !strings.Contains(string(got), "home__light_on") {
		t.Fatalf("found %v from %s", found, got)
	}
}

// A query's words match a tool's whole words or their starts, never the middle of one.
func TestFindToolsMatchesWordsAndTheirStarts(t *testing.T) {
	t.Parallel()
	tools := map[string]plugin.Tool{
		"civitai_save":     {Description: "Import a LoRA or picture from Civitai."},
		"collections":      {Description: "List and arrange collections."},
		"home__light_on":   {Description: "Turn a light on."},
		"home__thermostat": {Description: "Heat the station."},
	}
	for query, want := range map[string][]string{
		"turn on a light": {"home__light_on"},
		"collect":         {"collections"},
		"LoRA, please":    {"civitai_save"},
		"stat":            {"home__thermostat"},
		"ion":             nil,
		"on a":            nil,
		"heat and light":  {"home__light_on", "home__thermostat"},
	} {
		var found []string
		args, _ := json.Marshal(map[string]string{"query": query})
		find(tools, string(args), &found)
		if slices.Sort(found); !slices.Equal(found, want) {
			t.Errorf("%q found %v, want %v", query, found, want)
		}
	}
}
