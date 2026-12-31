package writer

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A LoRA the Library describes as a subject, pose or motion leads the idea it is loaded for; a style doesn't.
func TestLoadedLoRAsLeadTheIdea(t *testing.T) {
	t.Parallel()
	known := loras.LoRAs{"leap": {Role: loras.RoleMotion, Description: "Leaping over things"}, "ink": {Role: loras.RoleStyle, Description: "Ink wash"},
		"glow": {Role: loras.RoleEnhancer, Description: "Soft light"}, "blank": {Role: loras.RoleConcept}}
	for name, c := range map[string]struct {
		lora  string
		leads bool
	}{
		"motion":      {"leap", true},
		"style":       {"ink", false},
		"enhancer":    {"glow", false},
		"undescribed": {"blank", false},
	} {
		w := Writing{Kind: "image", Model: "m", LoRAs: []string{c.lora}, Known: known}
		if user := w.Fresh(accounts.Account{}, "").Messages("")[1].Content; strings.Contains(user, "This is made to show what "+c.lora+" can do") != c.leads {
			t.Errorf("%s: whether the LoRA leads should be %v:\n%s", name, c.leads, user)
		}
	}
	w := Writing{Kind: "image", Model: "m", Change: "Move to a pier.", Source: "a heron", LoRAs: []string{"leap"}, Known: known}
	if user := w.Applied(accounts.Account{}, "").Messages()[1].Content; !strings.Contains(user, "Keep what leap is loaded for") {
		t.Errorf("a change should keep what its LoRA is for:\n%s", user)
	}
}
