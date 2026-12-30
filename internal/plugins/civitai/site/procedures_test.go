package site

import (
	"testing"
)

func TestUnflattenBounds(t *testing.T) {
	t.Parallel()
	for _, bad := range []string{`[{"a":1e30}]`, `[{"a":1.5}]`, `[{"a":99}]`} {
		if _, err := unflatten(bad); err == nil {
			t.Fatalf("unflatten(%s) should fail", bad)
		}
	}
}
