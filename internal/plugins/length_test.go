package plugins_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Every Chat reply sends every tool offered, so together they keep to a length (docs/review-rubric.md, 15). Where a
// new argument passes it, shorten another or name it as rare (calls.rare).
func TestChatsToolsKeepToALength(t *testing.T) {
	_, _, tools := everything(t, "http://radiance.invalid")
	a := accounts.Account{ID: 1, Role: accounts.Administrator}
	a.Access.Features = map[string]bool{"dream": true, "loras": true, "promptAssistant": true, "uncensoredModels": true}
	offer := calls.New(&assistant.Service{Services: plugin.Services{Tools: tools}}, nil).Offer(a, radiance.Capabilities{Tools: true, ImageInput: true}, true, nil, nil, true)
	raw, err := json.Marshal(offer.Offered)
	if err != nil {
		t.Fatal(err)
	}
	if words := len(strings.Fields(string(raw))); words > 3000 || words < 1500 {
		t.Errorf("Chat's %d tools take %d words", len(offer.Offered), words)
	}
}
