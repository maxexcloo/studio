package suggesting

import (
	"strings"
	"testing"
)

func TestMenuTextKeepsShortCleanBriefs(t *testing.T) {
	t.Parallel()
	got := steps([]Step{{
		Label:   "Golden Dusk",
		Brief:   "Warm backlit harbour glow across wet cobblestones and harbour mist",
		Request: "Relight the harbour in warm dusk light.",
	}}, func(string) string { return "" })
	if len(got) != 1 || len([]rune(got[0].Brief)) > 34 || strings.HasSuffix(got[0].Brief, "harbo") {
		t.Fatalf("unexpected brief trim: %+v", got)
	}
}
