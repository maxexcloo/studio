package turn

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// With Taste off for Chats a chat hears only the person's rules, is told so, and finds the taste tool
// only by looking for it; with it on, the tool is offered from the start.
func TestChatLeavesTasteAloneWhereOff(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ on, tools bool }{{true, true}, {false, true}, {true, false}, {false, false}} {
		on := c.on
		var system, all string
		var offered []string
		turns := make(chan plugin.ChatTurn, 8)
		s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			if strings.HasPrefix(messages[0].Content, "You are the Studio assistant.") {
				system, all, offered = messages[0].Content, "", nil
				for _, m := range messages {
					all += m.Content
				}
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
		if !c.tools {
			s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
				return []radiance.Model{{ID: "cloud/talker", Capabilities: radiance.Capabilities{Chat: true}}}, nil
			}
		}
		say(t, s, a, turns, "Hello")
		s.wait()
		// Their rules hold with their taste off, and what they ask for wins over them all the same.
		if !strings.Contains(system, "wins over their taste") || !strings.Contains(system, "linen") {
			t.Errorf("%+v: told %s", c, system)
		}
		if !c.tools {
			continue
		}
		if slices.Contains(offered, "taste") != on {
			t.Errorf("on %t: offered %q", on, offered)
		}
		_, deferred, _ := strings.Cut(system, "available via find_tools: ")
		if strings.Contains(deferred, "taste") == on {
			t.Errorf("on %t: to be found are %q", on, deferred)
		}
		if strings.Contains(system, "The user has Taste turned off for Chats") == on || strings.Count(all, "Lean toward what they like") != map[bool]int{true: 1}[on] || !strings.Contains(system, "linen") {
			t.Errorf("on %t: told %s", on, system)
		}
	}
}
