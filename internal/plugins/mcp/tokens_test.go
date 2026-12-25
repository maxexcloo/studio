package mcp

import (
	"strings"
	"testing"
)

func TestClientIDsKeepOnlyPlainIDs(t *testing.T) {
	t.Parallel()
	for value, want := range map[string]string{
		"0f8fad5b-d9cb-469f-a165-70867728950e": "0f8fad5b-d9cb-469f-a165-70867728950e",
		"lc1":                                  "lc1",
		"{{LIBRECHAT_BODY_CONVERSATIONID}}":    "",
		"a:b":                                  "",
		"line\nbreak":                          "",
		strings.Repeat("a", 129):               "",
		"":                                     "",
	} {
		if got := clientID(value); got != want {
			t.Errorf("clientID(%q) = %q, want %q", value, got, want)
		}
	}
}
