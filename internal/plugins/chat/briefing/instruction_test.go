package briefing

import (
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
)

// Chat mentions a plugin's tools in its system instruction only while that plugin is on.
func TestChatInstructionMentionsPluginsOnlyWhenEnabled(t *testing.T) {
	t.Parallel()
	check := func(enabled ...string) string {
		s := New(assistant.New(plugin.Services{Enabled: func(id string) bool { return slices.Contains(enabled, id) }}))
		return s.instruction()
	}
	none := strings.ToLower(check())
	// Taste's tool isn't offered while Taste is off.
	if strings.Contains(none, "call taste") || !strings.Contains(check("taste"), "call taste") {
		t.Fatalf("the instruction should send Chat to Taste only while it is on: %q", none)
	}
	// Chat's model writes every prompt itself, so nothing sends it to another writer.
	if strings.Contains(none, "scenes left open") || strings.Contains(none, "with scenes") {
		t.Errorf("the instruction should leave no prompt to another writer: %q", none)
	}
}
