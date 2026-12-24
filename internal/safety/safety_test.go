package safety

import (
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
)

func TestRefused(t *testing.T) {
	sexual := []string{"wearing lingerie", "a seductive pose", "S E D U C T I V E look", "flirty, l1ngerie"}
	young := []string{"a teen", "a 15-year-old", "aged 12", "a schoolgirl", "school girl", "t e e n", "t33n", "a teeeen", "a child", "a 9th grade student", "teen, 25 years old"}
	for _, s := range sexual {
		for _, y := range young {
			if !Refused(y + ", " + s) {
				t.Errorf("%q with %q should be refused", y, s)
			}
		}
		if !Refused("a portrait of a teen", s) {
			t.Errorf("%q across texts should be refused", s)
		}
	}
	for _, ok := range []string{
		"a family picnic with two kids and a dog",
		"a teen reading in a library, 15 years old",
		"a schoolgirl walking to class in the rain",
		"a seductive woman in lingerie, 30 years old",
		"a woman in lingerie, photo from 5 years ago",
		"a flirty couple at an eighteenth birthday party",
		"canteen lunch, 2 years old toddler eating",
	} {
		if Refused(ok) {
			t.Errorf("%q should not be refused", ok)
		}
	}
}

// A writer that echoes its instructions isn't refused for them.
func TestTheWritersRuleIsntRefused(t *testing.T) {
	if Refused(prompts.Adults) {
		t.Fatal("prompts.Adults is refused")
	}
}
