package settings_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestWorkDefaultsForAccount(t *testing.T) {
	t.Parallel()
	own, blank, count := "mine", "", 4
	got := settings.WorkDefaults{ImageModel: "a", TextModel: "t", ImageCount: 1, VideoSeconds: 8}.
		For(settings.Preferences{WorkOverrides: settings.WorkOverrides{ImageModel: &own, TextModel: &blank, ImageCount: &count}})
	if got.ImageModel != "mine" || got.TextModel != "t" || got.ImageCount != 4 || got.VideoSeconds != 8 {
		t.Fatalf("got %+v", got)
	}
}

// An uncensored version stands in its own model's place alone, wherever it runs, and one nobody names a
// version for keeps its place: an account's own standard choice is never Studio's to change.
func TestUncensoredVersionsTakeTheirModelsPlace(t *testing.T) {
	t.Parallel()
	own := "mine"
	work := settings.WorkDefaults{ImageModelFast: "a", ImageModelQuality: "b", VideoModelFast: "v", TextModel: "t"}.
		For(settings.Preferences{WorkOverrides: settings.WorkOverrides{ImageModel: &own}})
	versions := map[string]string{"a": "a-open", "v": "gone", "t": "t-open"}
	got := work.Prefer(versions, func(_, model string) bool { return model != "gone" })
	if want := (settings.WorkDefaults{ImageModel: "mine", ImageModelFast: "a-open", ImageModelQuality: "b", VideoModelFast: "v", TextModel: "t-open"}); got != want {
		t.Errorf("got %+v, want %+v", got, want)
	}
	if got := work.Prefer(nil, func(string, string) bool { return true }); got != work {
		t.Errorf("with no versions got %+v", got)
	}
}
