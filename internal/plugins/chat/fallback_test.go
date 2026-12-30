package chat

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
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
				if !strings.Contains(system, "Answer kindly.") || !strings.Contains(system, strings.TrimSpace(radiance.Variety["high"])) || radiance.ReasoningEffort(ctx) != "high" ||
					radiance.Temperature(ctx) == nil || *radiance.Temperature(ctx) != 0.4 || radiance.TopP(ctx) == nil || *radiance.TopP(ctx) != 0.7 {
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
				return conversations.SetUp(t.Context(), tx, "c", store.ChatPreset{Model: "cloud/talker", FallbackModel: c.fallback, Thinking: "high", Instructions: "Answer kindly.", Variety: "high", Temperature: &temperature, TopP: &topP})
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
