package conversing

import (
	"testing"
)

func TestEffort(t *testing.T) {
	t.Parallel()
	for _, test := range []struct{ model, thinking, want string }{
		{"cloud/talker", "", "low"},
		{"cloud/talker", "off", "none"},
		{"cloud/talker", "high", "high"},
		{"qwen-local", "", ""},
		{"qwen-local", "medium", "medium"},
	} {
		if got := Effort(test.model, test.thinking); got != test.want {
			t.Errorf("%s at %q asks for %q, want %q", test.model, test.thinking, got, test.want)
		}
	}
}
