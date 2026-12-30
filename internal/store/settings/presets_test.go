package settings_test

import (
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestPresetsValidChecksSamplingAndFallback(t *testing.T) {
	t.Parallel()
	n := func(v float64) *float64 { return &v }
	for name, c := range map[string]struct {
		p     settings.ChatPreset
		valid bool
	}{
		"plain":                {settings.ChatPreset{}, true},
		"steadiest":            {settings.ChatPreset{Temperature: n(0), TopP: n(0.01)}, true},
		"freest":               {settings.ChatPreset{Temperature: n(2), TopP: n(1)}, true},
		"temperature too low":  {settings.ChatPreset{Temperature: n(-0.1)}, false},
		"temperature too high": {settings.ChatPreset{Temperature: n(2.1)}, false},
		"no top P":             {settings.ChatPreset{TopP: n(0)}, false},
		"top P too high":       {settings.ChatPreset{TopP: n(1.1)}, false},
		"fallback":             {settings.ChatPreset{FallbackModel: "cloud/other"}, true},
		"preset as fallback":   {settings.ChatPreset{FallbackModel: "preset:own:Other"}, false},
	} {
		c.p.Name, c.p.Model = "Helper", "cloud/text"
		if got := settings.PresetsValid([]settings.ChatPreset{c.p}); got != c.valid {
			t.Errorf("%s: valid %v, want %v", name, got, c.valid)
		}
	}
	if settings.PresetsValid([]settings.ChatPreset{{Name: "Helper", Model: "preset:own:Other"}}) {
		t.Error("a preset should not stand on another")
	}
}

// A preset's ID tells an account's own from everyone's of the same name, and comes to neither an
// uncensored preset, an uncensored model nor an uncensored fallback without access to those.
func TestPresetResolvesByIDWithinAccess(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, id := testsqlite.OpenOwned(t)
	a := accounts.Account{ID: id}
	a.Access.Features = map[string]bool{"uncensoredModels": true}
	own := []settings.ChatPreset{{Name: "Helper", Model: "cloud/own", FallbackModel: "cloud/own-uncensored"}, {Name: "Open", Model: "cloud/own", Uncensored: true}, {Name: "Bare", Model: "cloud/own-uncensored"}}
	if _, err := s.Settings.PatchPreferences(ctx, a.ID, settings.Preferences{ChatPresets: &own}); err != nil {
		t.Fatal(err)
	}
	if err := s.Settings.SaveSetting(ctx, a.ID, settings.PresetsKey, []settings.ChatPreset{{Name: "helper", Model: "cloud/shared"}, {Name: "Shared", Model: "cloud/shared"}}, new(int64)); err != nil {
		t.Fatal(err)
	}
	for _, access := range []bool{true, false} {
		a.Access.Features = map[string]bool{"uncensoredModels": access}
		fallback := ""
		if access {
			fallback = "cloud/own-uncensored"
		}
		if p, err := s.Settings.Preset(ctx, a, "preset:own:helper"); err != nil || p.Model != "cloud/own" || p.FallbackModel != fallback {
			t.Errorf("access %v: own preset is %+v: %v", access, p, err)
		}
		if p, err := s.Settings.Preset(ctx, a, "preset:everyone:Helper"); err != nil || p.Model != "cloud/shared" {
			t.Errorf("access %v: everyone's preset is %+v: %v", access, p, err)
		}
		for _, id := range []string{"preset:own:Open", "preset:own:Bare"} {
			if _, err := s.Settings.Preset(ctx, a, id); access != (err == nil) || !access && !errors.Is(err, settings.ErrPreset) {
				t.Errorf("access %v: %s answered %v", access, id, err)
			}
		}
	}
	for _, id := range []string{"preset:own:Shared", "preset:everyone:Gone", "cloud/own"} {
		if _, err := s.Settings.Preset(ctx, a, id); !errors.Is(err, settings.ErrPreset) {
			t.Errorf("%s answered %v", id, err)
		}
	}
	offered, err := s.Settings.OfferedPresets(ctx, a)
	if err != nil || len(offered) != 3 || offered[0].ID != "preset:own:Helper" || offered[2].ID != "preset:everyone:Shared" {
		t.Errorf("offered presets: %+v: %v", offered, err)
	}
}
