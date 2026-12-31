package prompts

import (
	"strings"
	"testing"
)

func TestRefersBack(t *testing.T) {
	for prompt, refers := range map[string]bool{
		"A photograph of the same Korean woman with the dark bob at a bar.": true,
		"The woman from before, now on a tram.":                             true,
		"Like the previous image but at night.":                             true,
		"The dancer, as above, now seated.":                                 true,
		"A harbor seen from above at dawn.":                                 false,
		"Two sisters wear the same dress on a pier at dawn.":                false,
		"A woman walks along a pier before sunrise.":                        false,
		// Whatever it names, and only where the prompt hasn't shown it.
		"The same silver-haired gardener kneels among tulips.":           true,
		"In deep snow, the same gardener carries a lantern.":             true,
		"A spade leans on the wall of the same walled garden.":           true,
		"A gardener digs at dawn. By noon the same gardener rests.":      false,
		"A man and a boy wear the same coat.":                            false,
		"Three views side by side, with the same face and coat in each.": false,
		"A gardener waves and at the same time a dog leaps the wall.":    false,
	} {
		if got := RefersBack(prompt) != ""; got != refers {
			t.Errorf("%q: refers back %v, want %v", prompt, got, refers)
		}
	}
}

func TestOfferedCapsWhatAWriterSees(t *testing.T) {
	if got := Offered([]string{" ", ""}); got != "" {
		t.Errorf("blank labels gave %q", got)
	}
	got := Offered(append([]string{" Add \n Rain ", strings.Repeat("é", 50)}, make([]string, 30)...))
	if !strings.HasSuffix(got, ": Add Rain; "+strings.Repeat("é", 40)+".") {
		t.Errorf("offered %q, want tidy labels of at most 40 characters", got)
	}
}

// What is asked of a body must show, whoever writes the prompt, by what the writer adds and nothing asked for.
func TestCraftShowsWhatIsAskedOfABody(t *testing.T) {
	for _, part := range []string{"asked of a body shows", "how it looks on this person", "you add reveal it"} {
		if !strings.Contains(Craft, part) {
			t.Errorf("how a prompt is written leaves out %q", part)
		}
	}
}
