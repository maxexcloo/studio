package plugin_test

import (
	"errors"
	"maps"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
)

type fake struct {
	needs []string
	err   error
}

func (f fake) Needs() []string { return f.needs }

func (f fake) Configure(plugin.Services, map[string]any) (plugin.Contribution, error) {
	return plugin.Contribution{}, f.err
}

func TestOnlyAMissingKeyKeepsAPluginAndWhatNeedsItWaiting(t *testing.T) {
	registered := map[string]plugin.Plugin{
		"broken":  fake{err: errors.New("url: expected an address")},
		"deeper":  fake{needs: []string{"needing"}},
		"fine":    fake{},
		"keyed":   fake{err: &plugin.EnvError{Field: "api-key-env"}},
		"needing": fake{needs: []string{"keyed"}},
		"off":     fake{err: &plugin.EnvError{Field: "api-key-env"}},
	}
	configs := map[string]config.Plugin{"off": {}}
	for _, id := range []string{"broken", "deeper", "fine", "keyed", "needing"} {
		configs[id] = config.Plugin{Enabled: true}
	}
	want := map[string]string{
		"keyed":   "Off until STUDIO_KEYED_API_KEY is set",
		"needing": "Off until Keyed is on",
		"deeper":  "Off until Needing is on",
	}
	if got := plugin.Waiting(registered, configs, plugin.Services{}); !maps.Equal(got, want) {
		t.Errorf("waiting %v, want %v", got, want)
	}
}
