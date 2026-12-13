package store

import "testing"

func TestWorkDefaultsForAccount(t *testing.T) {
	own, blank := "mine", ""
	got := WorkDefaults{ImageModel: "a", EditModel: "b", VideoModel: "c"}.For(Preferences{ImageModel: &own, EditModel: &blank})
	if got.ImageModel != "mine" || got.EditModel != "b" || got.VideoModel != "c" {
		t.Fatalf("got %+v", got)
	}
}
