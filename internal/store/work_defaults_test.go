package store

import "testing"

func TestWorkDefaultsForAccount(t *testing.T) {
	t.Parallel()
	own, blank, count := "mine", "", 4
	got := WorkDefaults{ImageModel: "a", TextModel: "t", ImageCount: 1, VideoSeconds: 8}.
		For(Preferences{WorkOverrides: WorkOverrides{ImageModel: &own, TextModel: &blank, ImageCount: &count}})
	if got.ImageModel != "mine" || got.TextModel != "t" || got.ImageCount != 4 || got.VideoSeconds != 8 {
		t.Fatalf("got %+v", got)
	}
}

// An uncensored model stands in its own slot's place alone, and only where it runs.
func TestUncensoredModelsGoFirst(t *testing.T) {
	t.Parallel()
	own := "own-fast"
	work := WorkDefaults{ImageModel: "a", ImageModelFast: "b", VideoModel: "v", TextModel: "t",
		ImageModelFastUncensored: "studio-fast", VideoModelUncensored: "gone", TextModelUncensored: "preset:everyone:Open"}.
		For(Preferences{WorkOverrides: WorkOverrides{ImageModelFastUncensored: &own}})
	runs := func(_, model string) bool { return model != "gone" }
	if got := work.Prefer(runs); got.ImageModel != "a" || got.ImageModelFast != "own-fast" || got.VideoModel != "v" || got.TextModel != "preset:everyone:Open" {
		t.Errorf("got %+v", got)
	}
	if got := (Account{}).ShownWork(work).Prefer(runs); got != (WorkDefaults{ImageModel: "a", ImageModelFast: "b", VideoModel: "v", TextModel: "t"}) {
		t.Errorf("without access got %+v", got)
	}
}

func TestUncensoredModelsAreCheckedAsTheOthersAre(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		work          WorkDefaults
		valid, shared bool
	}{
		"a class as the default":  {WorkDefaults{ImageModelUncensored: SpeedFast, VideoModelUncensored: SpeedQuality}, true, true},
		"a class as Fast":         {WorkDefaults{ImageModelFastUncensored: SpeedQuality}, false, true},
		"a class as Quality":      {WorkDefaults{VideoModelQualityUncensored: SpeedFast}, false, true},
		"an untrimmed text model": {WorkDefaults{TextModelUncensored: " t"}, false, true},
		"a preset for everyone":   {WorkDefaults{TextModelUncensored: "preset:everyone:Open"}, true, true},
		"an account's own preset": {WorkDefaults{TextModelUncensored: "preset:own:Open"}, true, false},
	} {
		if c.work.Valid() != c.valid || c.work.Shared() != c.shared {
			t.Errorf("%s: valid %v, shared %v", name, c.work.Valid(), c.work.Shared())
		}
	}
}
