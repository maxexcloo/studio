package briefing

import (
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
)

func instructed(enabled ...string) string {
	return New(assistant.New(plugin.Services{Enabled: func(id string) bool { return slices.Contains(enabled, id) }})).instruction()
}

// Chat mentions a plugin in its system instruction only while that plugin is on.
func TestChatInstructionMentionsPluginsOnlyWhenEnabled(t *testing.T) {
	t.Parallel()
	for id, word := range map[string]string{"taste": "Taste", "dream": "projects"} {
		if strings.Contains(instructed(), word) || !strings.Contains(instructed(id), word) {
			t.Errorf("the instruction should speak of %s only while it is on: %q", word, instructed(id))
		}
	}
}

// Chat's model writes every prompt itself, by the rules every writer shares, with what is asked of a person
// ahead of what it adds, as a scene put first shrinks them in the picture.
func TestChatInstructionSaysHowPromptsAreWritten(t *testing.T) {
	t.Parallel()
	got := instructed()
	if strings.Count(got, prompts.Craft) != 1 {
		t.Errorf("the instruction should say how every prompt is written once: %q", got)
	}
	last := -1
	for _, rule := range []string{"opens every prompt", "how someone is built or looks", "unlike the others", "word for word the same"} {
		at := strings.Index(got, rule)
		if at <= last {
			t.Errorf("the instruction leaves out %q, or says it out of order: %q", rule, got)
		}
		last = at
	}
}

// Rules added to a long instruction are lost, so one is added only where another goes.
func TestChatInstructionStaysShort(t *testing.T) {
	t.Parallel()
	const most = 450
	if words := len(strings.Fields(instructed("taste", "dream"))); words > most {
		t.Errorf("Chat's instruction is %d words, more than %d: say it shorter, or drop another rule", words, most)
	}
}
