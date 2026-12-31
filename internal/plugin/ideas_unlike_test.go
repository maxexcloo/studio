package plugin

import (
	"slices"
	"testing"
)

func TestUnlikeThinsNearCopies(t *testing.T) {
	t.Parallel()
	texts := []string{"a lighthouse in fog", "a lighthouse in thick fog", "a baker dusting loaves", "a lighthouse at dusk"}
	for n, want := range map[int][]string{0: nil, 2: {texts[0], texts[2]}, 9: {texts[0], texts[2], texts[3], texts[1]}} {
		if got := unlike(texts, n); !slices.Equal(got, want) {
			t.Errorf("%d: %q, want %q", n, got, want)
		}
	}
}
