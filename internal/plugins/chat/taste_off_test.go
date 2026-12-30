package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
)

// With Taste off for Chats a chat hears only the person's rules, is told so, and finds the taste tool
// only by looking for it; with it on, the tool is offered from the start.
func TestChatLeavesTasteAloneWhereOff(t *testing.T) {
	t.Parallel()
	for _, on := range []bool{true, false} {
		var system string
		var offered []string
		turns := make(chan plugin.ChatTurn, 8)
		s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			if strings.HasPrefix(messages[0].Content, "You are the Studio assistant.") {
				system, offered = messages[0].Content, nil
				for _, tool := range tools {
					offered = append(offered, tool.Function.Name)
				}
			}
			return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
		}, func(kind string, value any) {
			if kind == "chat.turn" {
				turns <- value.(plugin.ChatTurn)
			}
		})
		steering := taste.Steering{On: on, Always: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "linen", Always: true}}}}
		if on {
			steering.Likes.Text = "Quiet pictures"
		}
		s.Enabled = func(id string) bool { return id == "taste" }
		s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: steering}})
		s.Tools = map[string]plugin.Tool{"taste": {Description: "Read the user's taste", InputSchema: json.RawMessage(`{"type":"object"}`)}}
		for i := range 20 {
			s.Tools[fmt.Sprintf("extra_tool_%02d", i)] = plugin.Tool{Description: "Extra tool", InputSchema: json.RawMessage(`{"type":"object"}`)}
		}
		say(t, s, a, turns, "Hello")
		s.wg.Wait()
		if slices.Contains(offered, "taste") != on {
			t.Errorf("on %t: offered %q", on, offered)
		}
		_, deferred, _ := strings.Cut(system, "available via find_tools: ")
		if strings.Contains(deferred, "taste") == on {
			t.Errorf("on %t: to be found are %q", on, deferred)
		}
		if strings.Contains(system, "The user has Taste turned off for Chats") == on || strings.Contains(system, "Lean toward what they like") != on || !strings.Contains(system, "linen") {
			t.Errorf("on %t: told %s", on, system)
		}
	}
}
