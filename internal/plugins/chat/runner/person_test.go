package runner

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/capability"
)

// Only pictures on one model, with no pictures of the person's or a character's to follow, are held to the
// first of them, and only a model that takes a picture can be.
func TestOnlyACallWithNothingElseToFollowTakesItsFirstPicture(t *testing.T) {
	t.Parallel()
	for args, want := range map[string]bool{
		`{}`: true,
		`{"kind":"image","models":["m"],"characters":[]}`: true,
		`{"kind":"video"}`:        false,
		`{"models":["m","n"]}`:    false,
		`{"characters":["Mara"]}`: false,
		`{"references":[4]}`:      false,
	} {
		if got := onePerson(true, json.RawMessage(args)); got != want || onePerson(false, json.RawMessage(args)) {
			t.Errorf("%s follows its first picture: %t, want %t", args, got, want)
		}
	}
	for want, cards := range map[bool][]capability.Set{
		true:  {{Kind: "image", Edit: true}, {Kind: "image", References: 1}},
		false: {{}, {Kind: "image"}, {Kind: "video", References: 1}},
	} {
		for _, card := range cards {
			if takes(card) != want {
				t.Errorf("%+v takes a picture: %t, want %t", card, !want, want)
			}
		}
	}
}
