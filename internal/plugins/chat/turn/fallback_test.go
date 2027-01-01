package turn

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
)

// A chat set up by a preset turns to the preset's fallback after an outage and after a refusal, with
// everything else it set up kept, and to none its account may not use.
func TestChatFallsBackWithItsSetup(t *testing.T) {
	t.Parallel()
	const refusal = "I'm sorry, but I can't help with that."
	for name, c := range map[string]struct {
		reply      string
		err        error
		fallback   string
		uncensored bool
		asked      []string
		last       string
	}{
		"answers":              {"Hello.", nil, "cloud/spare", false, []string{"cloud/talker"}, "Hello."},
		"refusal":              {refusal, nil, "cloud/spare", false, []string{"cloud/talker", "cloud/spare"}, "Spare."},
		"outage":               {"", &remote.Error{Status: 503}, "cloud/spare", false, []string{"cloud/talker", "cloud/spare"}, "Spare."},
		"without access":       {refusal, nil, "cloud/spare-uncensored", false, []string{"cloud/talker"}, refusal},
		"with access":          {refusal, nil, "cloud/spare-uncensored", true, []string{"cloud/talker", "cloud/spare-uncensored"}, "Spare."},
		"fallback is gone too": {refusal, nil, "cloud/broken", false, []string{"cloud/talker", "cloud/broken"}, refusal},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			turns := make(chan plugin.ChatTurn, 16)
			var mu sync.Mutex
			var asked []string
			s, a := testChat(t, func(ctx context.Context, model string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				mu.Lock()
				defer mu.Unlock()
				if !slices.Contains(asked, model) {
					asked = append(asked, model)
				}
				system := messages[0].Content
				if !strings.Contains(system, "Answer kindly.") || !strings.Contains(system, strings.TrimSpace(asking.Variety["high"])) || asking.ReasoningEffort(ctx) != "high" ||
					asking.Temperature(ctx) == nil || *asking.Temperature(ctx) != 0.4 || asking.TopP(ctx) == nil || *asking.TopP(ctx) != 0.7 {
					t.Errorf("%s was asked without the chat's setup", model)
				}
				switch {
				case model == "cloud/broken":
					return radiance.ChatMessage{}, errors.New("broken")
				case strings.HasPrefix(model, "cloud/spare"):
					return radiance.ChatMessage{Role: "assistant", Content: "Spare."}, nil
				}
				return radiance.ChatMessage{Role: "assistant", Content: c.reply}, c.err
			}, func(kind string, value any) {
				if kind == "chat.turn" {
					turns <- value.(plugin.ChatTurn)
				}
			})
			a.Access.AllModels = true
			a.Access.Features["uncensoredModels"] = c.uncensored
			talker, _ := s.Cloud.Models(t.Context())
			listed := []radiance.Model{}
			for _, id := range []string{"cloud/talker", "cloud/spare", "cloud/spare-uncensored", "cloud/broken"} {
				m := talker[0]
				m.ID, m.Capabilities.Reasoning = id, true
				listed = append(listed, m)
			}
			s.Cloud.Models = func(context.Context) ([]radiance.Model, error) { return listed, nil }
			temperature, topP := 0.4, 0.7
			if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
				_, err := tx.ExecContext(t.Context(), `UPDATE chat_conversations SET fallback_model=?,thinking='high',instructions='Answer kindly.',variety='high',temperature=?,top_p=? WHERE id='c'`,
					c.fallback, temperature, topP)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			if turn := say(t, s, a, turns, "Hello"); turn.Status != "idle" {
				t.Errorf("the turn ended %+v", turn)
			}
			mu.Lock()
			defer mu.Unlock()
			if !slices.Equal(asked, c.asked) {
				t.Errorf("asked %v, want %v", asked, c.asked)
			}
			messages, err := s.conversations.Records(t.Context(), a.ID, "c", 0, false)
			if err != nil || len(messages) == 0 || messages[len(messages)-1].Content != c.last {
				t.Errorf("the chat ends %+v: %v", messages, err)
			}
		})
	}
}

// A fallback that takes over a reply goes on with the Enhance its first model set for the chat in it.
func TestAFallbackKeepsTheEnhanceTheReplySet(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 16)
	told := make(chan bool, 4)
	s, a := testChat(t, func(_ context.Context, model string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if model == "cloud/spare" {
			told <- strings.Contains(messages[0].Content, "Enhance turned on")
			return radiance.ChatMessage{Role: "assistant", Content: "Every prompt is tidied from now on."}, nil
		}
		if messages[len(messages)-1].Role == "tool" {
			return radiance.ChatMessage{}, &remote.Error{Status: 400}
		}
		call := radiance.ChatCall{ID: "call", Type: "function"}
		call.Function.Name, call.Function.Arguments = "chat_enhance", `{"level":"improve:tidy"}`
		return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	a.Access.AllModels = true
	listed, _ := s.Cloud.Models(t.Context())
	spare := listed[0]
	spare.ID = "cloud/spare"
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) { return []radiance.Model{listed[0], spare}, nil }
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE chat_conversations SET fallback_model='cloud/spare' WHERE id='c'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if turn := say(t, s, a, turns, "Tidy every prompt from now on"); turn.Status != "idle" {
		t.Fatalf("the turn ended %+v", turn)
	}
	if c, err := s.conversations.Lookup(t.Context(), a.ID, "c"); err != nil || c.Enhance != "improve:tidy" {
		t.Fatalf("the chat's Enhance is %q: %v", c.Enhance, err)
	}
	if !<-told {
		t.Error("the fallback wasn't told the chat's Enhance is on")
	}
}
