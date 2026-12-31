package turn

import (
	"context"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Chat is told what a clip's movement is to be, with tools or without, but not the motion writer's own rules, and a
// chat about anything else goes without.
func TestChatAboutVideoKeepsMovementNatural(t *testing.T) {
	t.Parallel()
	for words, want := range map[string]bool{
		"Make a video of her walking along the pier": true,
		"Make a picture of her on the pier":          false,
		"What should I cook tonight?":                false,
	} {
		for _, tools := range []bool{true, false} {
			systems, turns := make(chan string, 8), make(chan plugin.ChatTurn, 8)
			s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				select {
				case systems <- messages[0].Content:
				default:
				}
				return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
			}, func(_ string, value any) {
				if turn, ok := value.(plugin.ChatTurn); ok {
					turns <- turn
				}
			})
			talker := radiance.Model{ID: "cloud/talker"}
			talker.Capabilities.Chat, talker.Capabilities.Tools = true, tools
			s.Cloud.Models = func(context.Context) ([]radiance.Model, error) { return []radiance.Model{talker}, nil }
			if turn := say(t, s, a, turns, words); turn.Status != "idle" {
				t.Fatalf("%q ended %+v", words, turn)
			}
			// The reply's own request comes before those that name the chat and suggest what is next.
			if system := <-systems; strings.Contains(system, motion.Alive) != want || strings.Contains(system, motion.Natural) || strings.Contains(system, "can't use Studio's tools") == tools {
				t.Errorf("%q with tools %v, want the rules %v:\n%s", words, tools, want, system)
			}
		}
	}
}
