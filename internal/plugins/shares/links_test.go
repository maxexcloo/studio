package shares

import (
	"encoding/json"
	"testing"
)

func TestChatAsksBeforeRevokingLinks(t *testing.T) {
	t.Parallel()
	for action, want := range map[string]bool{"list": false, "revoke": true, "revoke_all": true} {
		if got := asksRevoke(json.RawMessage(`{"action":"` + action + `"}`)); got != want {
			t.Errorf("%s asks: %v, want %v", action, got, want)
		}
	}
}
