package taste

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/prompts"
)

func TestTasteIsKeptToByLeavingOut(t *testing.T) {
	if Taste(nil) != "" {
		t.Error("no taste should say nothing")
	}
	got := Taste([]string{"Less of: denim, baggy clothes"})
	if !strings.Contains(got, Dislikes) || !strings.HasSuffix(got, "\nLess of: denim, baggy clothes") {
		t.Errorf("taste should say how to keep to its lines: %q", got)
	}
	for _, rule := range []string{prompts.Craft, Dislikes} {
		if !strings.Contains(rule, prompts.Unnamed) {
			t.Errorf("%q should keep what is unwanted from being named", rule)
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
