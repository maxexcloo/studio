package rewriting

import (
	"testing"
)

func TestCopiedComparativeAllowsWordsThatBelong(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ change, before, after, want string }{
		{"make it  Darker sky", "a field", "a field under a darker sky", "darker sky"},
		{"longer hair", "a woman, longer hair, red dress", "a woman, longer hair past the waist, red dress", ""},
		{`a sign saying "more tea"`, "a cafe", `a cafe with a sign reading "more tea"`, ""},
		{"taller tree", "a tree", "a towering tree", ""},
	} {
		if got := copiedComparative(c.change, c.before, c.after); got != c.want {
			t.Errorf("%q gave %q, want %q", c.change, got, c.want)
		}
	}
}
