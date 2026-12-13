package store

import "testing"

func TestWorkDefaultsForAccount(t *testing.T) {
	own, blank, count := "mine", "", 4
	got := WorkDefaults{ImageModel: "a", EditModel: "b", TextModel: "t", ImageCount: 1, VideoSeconds: 8}.
		For(Preferences{WorkOverrides: WorkOverrides{ImageModel: &own, TextModel: &blank, ImageCount: &count}})
	if got.ImageModel != "mine" || got.EditModel != "b" || got.TextModel != "t" || got.ImageCount != 4 || got.VideoSeconds != 8 {
		t.Fatalf("got %+v", got)
	}
}
