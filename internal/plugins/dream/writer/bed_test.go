package writer

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A LoRA the Library describes as a subject, pose or motion or a
// style explored, leads the idea it is loaded for.
func TestLoadedLoRAsLeadTheIdea(t *testing.T) {
	t.Parallel()
	known := library.LoRAs{"leap": {Role: library.RoleMotion, Description: "Leaping over things"}, "ink": {Role: library.RoleStyle, Description: "Ink wash"},
		"glow": {Role: library.RoleEnhancer, Description: "Soft light"}, "blank": {Role: library.RoleConcept}}
	for name, c := range map[string]struct {
		lora, aim string
		leads     bool
	}{
		"motion":         {"leap", "", true},
		"explored style": {"ink", "the ink LoRA", true},
		"style":          {"ink", "", false},
		"enhancer":       {"glow", "", false},
		"undescribed":    {"blank", "the blank LoRA", false},
	} {
		w := Writing{Kind: "image", Model: "m", LoRAs: []string{c.lora}, Aim: c.aim, Known: known}
		if user := w.Messages(accounts.Account{}, "")[1].Content; strings.Contains(user, "This is made to show what "+c.lora+" can do") != c.leads {
			t.Errorf("%s: whether the LoRA leads should be %v:\n%s", name, c.leads, user)
		}
	}
	w := Writing{Kind: "image", Model: "m", Mode: "revisit", Change: "Move to a pier.", Source: "a heron", LoRAs: []string{"leap"}, Known: known}
	if user := w.ChangeMessages(accounts.Account{}, "")[1].Content; !strings.Contains(user, "Keep what leap is loaded for") {
		t.Errorf("a revisit should keep what its LoRA is for:\n%s", user)
	}
}
