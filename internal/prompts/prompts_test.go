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
