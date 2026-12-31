package cloud

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A cloud request carries its preset's setup, and a preset's own fallback goes before the model's
// uncensored version. Without a preset it carries no sampling. Not parallel: it sets the gateway's key.
func TestPresetSetsUpACloudRequest(t *testing.T) {
	var sent []map[string]any
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"},{"id":"cloud/writer-uncensored"}]}`)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		sent = append(sent, body)
		fmt.Fprint(w, `{"choices":[{"message":{"content":"I'm sorry, but I can't help with that."}}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	temperature, topP := 0.0, 0.9
	preset := settings.ChatPreset{Model: "cloud/writer", Instructions: "Be brief.", Thinking: "high", Temperature: &temperature, TopP: &topP}
	backed := preset
	backed.FallbackModel = "cloud/spare"
	allowed := asking.WithUncensored(t.Context(), true)
	ask := func(p *asking.Preset) []map[string]any {
		t.Helper()
		sent = nil
		if _, err := cloud.Chat(asking.WithPreset(allowed, p), "cloud/writer", []radiance.ChatMessage{{Role: "user", Content: "Write it"}}); err != nil {
			t.Fatal(err)
		}
		return sent
	}
	for _, body := range ask(&asking.Preset{ChatPreset: preset}) {
		text, _ := json.Marshal(body["messages"])
		if body["temperature"] != 0.0 || body["top_p"] != 0.9 || body["reasoning_effort"] != "high" || !strings.Contains(string(text), "Be brief.") {
			t.Errorf("%v was asked without the preset's setup: %v", body["model"], body)
		}
	}
	if len(sent) != 2 {
		t.Errorf("a refusal should retry uncensored without a fallback, asked %d times", len(sent))
	}
	if ask(&asking.Preset{ChatPreset: backed}); len(sent) != 1 {
		t.Errorf("a refusal should be left to the preset's fallback, asked %d times", len(sent))
	}
	for _, body := range ask(nil) {
		if _, ok := body["temperature"]; ok || body["top_p"] != nil || body["reasoning_effort"] != "none" {
			t.Errorf("without a preset nothing should be added: %v", body)
		}
	}
}

// A cloud preset that leaves Thinking at Default writes without it, as its model does with no preset, and one
// that chooses a level writes at that, with room for it.
func TestAPresetThinksAsItWritesOnlyWhereItSays(t *testing.T) {
	var sent map[string]any
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"}]}`)
			return
		}
		sent = map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&sent)
		if sent["stream"] == true {
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"text\\\":\\\"a\\\"}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			return
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"{\"text\":\"a\"}"}}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	messages := []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
	fit := func(ctx context.Context) context.Context {
		return asking.Fit(ctx, radiance.Model{ID: "cloud/writer"})
	}
	ways := map[string]func(ctx context.Context) error{
		"structured": func(ctx context.Context) error {
			_, _, err := asking.Write(ctx, messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
				return cloud.Chat(ctx, "cloud/writer", messages)
			}, func(*struct{ Text string }) string { return "" })
			return err
		},
		"structured, streamed": func(ctx context.Context) error {
			_, _, err := asking.Write(ctx, messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
				reply, err := cloud.Converse(fit(ctx), "cloud/writer", messages, nil, nil)
				return reply.Content, err
			}, func(*struct{ Text string }) string { return "" })
			return err
		},
		"plain": func(ctx context.Context) error {
			_, err := cloud.Converse(fit(ctx), "cloud/writer", messages, nil, nil)
			return err
		},
		"vision": func(ctx context.Context) error {
			_, err := asking.See(ctx, cloud.Gateway, "cloud/writer", "Look.", nil)
			return err
		},
	}
	for way, ask := range ways {
		for thinking, want := range map[string]string{"": "none", "off": "none", "low": "low", "high": "high"} {
			ctx := asking.WithPreset(asking.WithJob(t.Context(), "title-test"), &asking.Preset{ChatPreset: settings.ChatPreset{Model: "cloud/writer", Thinking: thinking}})
			if err := ask(ctx); err != nil {
				t.Fatal(err)
			}
			t.Logf("%s, thinking %q: effort %v, cap %v", way, thinking, sent["reasoning_effort"], sent["max_completion_tokens"])
			if sent["reasoning_effort"] != want {
				t.Errorf("%s: a preset set to %q thinks at %v, want %s", way, thinking, sent["reasoning_effort"], want)
			}
		}
	}
}
