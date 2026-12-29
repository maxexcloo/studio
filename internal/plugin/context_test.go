package plugin

import (
	"strings"
	"testing"
)

func TestAChatLeadsOnceItHasADirection(t *testing.T) {
	t.Parallel()
	for context, want := range map[string]bool{
		"": false,
		"Source chat: Talk\nChat direction: Winter.":            false,
		ChatAsked + "A lighthouse":                              false,
		ChatAsked + strings.Repeat("a keeper climbs ", 20):      true,
		ChatAsked + "A lighthouse\n" + ChatAsked + "At dusk":    true,
		ChatAsked + "A lighthouse\n" + ChatFollowed + "He runs": true,
	} {
		if got := ChatLed(context); got != want {
			t.Errorf("ChatLed(%q) = %t, want %t", context, got, want)
		}
	}
}
