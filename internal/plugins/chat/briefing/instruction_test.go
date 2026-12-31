package briefing

import (
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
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
	// What the person asks of who is shown leads a prompt, as a scene put first shrinks it in the picture.
	first := "name that person in the first sentence and give all of it there"
	if at := strings.Index(none, first); at < 0 || at > strings.Index(none, "word and frame each in its own way") {
		t.Errorf("the instruction should put what is asked of a person first: %q", none)
	}
	// How such a wish shows is every writer's rule, which Chat takes as it is.
	if !strings.Contains(check(), prompts.Craft) {
		t.Errorf("the instruction leaves out how every prompt is written: %q", none)
	}
	// Chat's model writes every prompt itself, so nothing sends it to another writer.
	if strings.Contains(none, "scenes left open") || strings.Contains(none, "with scenes") {
		t.Errorf("the instruction should leave no prompt to another writer: %q", none)
	}
}
