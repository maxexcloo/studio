package cloud

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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
	allowed := radiance.WithUncensored(t.Context(), true)
	ask := func(p *radiance.Preset) []map[string]any {
		t.Helper()
		sent = nil
		if _, err := cloud.Chat(radiance.WithPreset(allowed, p), "cloud/writer", []radiance.ChatMessage{{Role: "user", Content: "Write it"}}); err != nil {
			t.Fatal(err)
		}
		return sent
	}
	for _, body := range ask(&radiance.Preset{ChatPreset: preset}) {
		text, _ := json.Marshal(body["messages"])
		if body["temperature"] != 0.0 || body["top_p"] != 0.9 || body["reasoning_effort"] != "high" || !strings.Contains(string(text), "Be brief.") {
			t.Errorf("%v was asked without the preset's setup: %v", body["model"], body)
		}
	}
	if len(sent) != 2 {
		t.Errorf("a refusal should retry uncensored without a fallback, asked %d times", len(sent))
	}
	if ask(&radiance.Preset{ChatPreset: backed}); len(sent) != 1 {
		t.Errorf("a refusal should be left to the preset's fallback, asked %d times", len(sent))
	}
	for _, body := range ask(nil) {
		if _, ok := body["temperature"]; ok || body["top_p"] != nil || body["reasoning_effort"] != "none" {
			t.Errorf("without a preset nothing should be added: %v", body)
		}
	}
}
