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
		"Two sisters wear the same dress on a pier at dawn.":                false,
		"A woman walks along a pier before sunrise.":                        false,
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
