package rewriting

import (
	"strings"
	"testing"
)

// A long chat's oldest messages are left out of what a rewriter is told, never its latest.
func TestAskedKeepsTheLatest(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("x", mostSaid)
	if got := Asked([]string{"No hats", long, "latest"}, ""); strings.Contains(got, "No hats") || strings.Contains(got, "xx") || !strings.Contains(got, `["latest"]`) {
		t.Errorf("told %.200q", got)
	}
	if got := Asked([]string{"No hats", long}, ""); strings.Contains(got, "No hats") || !strings.Contains(got, long) {
		t.Errorf("told %.200q", got)
	}
	if got := Asked(nil, " "); got != "" {
		t.Errorf("told %q of nothing said", got)
	}
}
