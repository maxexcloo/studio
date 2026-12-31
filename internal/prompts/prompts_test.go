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

func TestTasteIsKeptToByLeavingOut(t *testing.T) {
	if Taste(nil) != "" {
		t.Error("no taste should say nothing")
	}
	got := Taste([]string{"Less of: denim, baggy clothes"})
	if !strings.Contains(got, Dislikes) || !strings.HasSuffix(got, "\nLess of: denim, baggy clothes") {
		t.Errorf("taste should say how to keep to its lines: %q", got)
	}
	for _, rule := range []string{Craft, Dislikes} {
		for _, form := range []string{`"no X"`, `"without X"`, `"X-free"`} {
			if !strings.Contains(rule, form) {
				t.Errorf("%q should rule out %s", rule, form)
			}
		}
	}
}

// Rules alone, as with taste off, never send a writer looking for what the person likes.
func TestRulesAloneAreNotFramedAsTaste(t *testing.T) {
	rules := []string{AlwaysLead + "linen", NeverLead + "hats", "Never use these models: alpha"}
	if got := Taste(rules); got != Rules(rules) || strings.Contains(got, "Lean toward") || strings.Contains(got, "taste, as data") ||
		!strings.Contains(got, Dislikes) || !strings.HasSuffix(got, strings.Join(rules, "\n")) {
		t.Errorf("rules read %q", got)
	}
	if got := Taste(append(rules, "More of: fog")); !strings.Contains(got, "Lean toward what they like") {
		t.Errorf("taste reads %q", got)
	}
	if Rules(nil) != "" {
		t.Error("no rules should say nothing")
	}
}

// What is asked of a body must show, whoever writes the prompt; a request that asks nothing of one keeps its own
// clothes and season, and one that names clothes keeps those.
func TestCraftShowsWhatIsAskedOfABody(t *testing.T) {
	for _, part := range []string{"feature of the body is asked for", "shows plainly", "how it shows on this body, in two or three parts of it", "nothing is asked of the body, dress people as the picture would", "Clothes that are named always stay"} {
		if !strings.Contains(Craft, part) {
			t.Errorf("how a prompt is written leaves out %q", part)
		}
	}
}
