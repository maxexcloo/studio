package choosing

import (
	"context"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A text model that runs is kept. One that can't gives way to Studio's cloud model, then to one Radiance has
// open, then to the first it has, and names nothing where the list can't be read.
func TestATextModelGivesWayInOrder(t *testing.T) {
	t.Parallel()
	open := radiance.Model{ID: "open", State: "resident", Capabilities: radiance.Capabilities{Chat: true}}
	cold := radiance.Model{ID: "cold", State: "cold", Capabilities: radiance.Capabilities{Chat: true}}
	down := errors.New("Radiance is down")
	chat := func(context.Context, string, []radiance.ChatMessage) (string, error) { return "", nil }
	for name, c := range map[string]struct {
		studio, chosen string
		runs           map[string]bool
		ready          []radiance.Model
		err            error
		want           string
	}{
		"a preset that runs":          {"cloud/usual", "preset:own:Mine", map[string]bool{"preset:own:Mine": true}, nil, nil, "preset:own:Mine"},
		"a preset that can't":         {"cloud/usual", "preset:own:Mine", map[string]bool{"cloud/usual": true}, nil, nil, "cloud/usual"},
		"a cloud model":               {"", "cloud/own", map[string]bool{"cloud/own": true}, nil, nil, "cloud/own"},
		"a cloud model not allowed":   {"cloud/usual", "cloud/own", nil, []radiance.Model{cold, open}, nil, "open"},
		"a Radiance model":            {"cloud/usual", "cold", map[string]bool{"cold": true, "cloud/usual": true}, []radiance.Model{cold, open}, nil, "cold"},
		"a Radiance model that went":  {"cloud/usual", "gone", map[string]bool{"cloud/usual": true}, []radiance.Model{open}, nil, "cloud/usual"},
		"none, with no cloud":         {"", "", nil, []radiance.Model{cold, open}, nil, "open"},
		"none, with nothing to offer": {"", "", nil, nil, nil, ""},
		"while Radiance is down":      {"cloud/usual", "cold", map[string]bool{"cloud/usual": true}, nil, down, ""},
	} {
		runs := func(id string) bool { return c.runs[id] }
		got, err := (&Assistant{Model: c.studio, CloudChat: chat}).Text(t.Context(), accounts.Account{}, c.chosen, Offer{Cloud: runs, Preset: runs,
			Served: func(model string) (bool, error) { return runs(model), c.err },
			Ready:  func() ([]radiance.Model, error) { return c.ready, c.err }})
		if got != c.want || !errors.Is(err, c.err) {
			t.Errorf("%s came to %q, %v; want %q", name, got, err, c.want)
		}
	}
}
