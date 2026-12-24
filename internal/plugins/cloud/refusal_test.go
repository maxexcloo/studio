package cloud

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A censored model's refusal retries once on its uncensored version, only where the account may
// use one; a streamed reply, already shown, doesn't.
func TestRefusedRequestsRetryUncensored(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"},{"id":"cloud/writer-uncensored"}]}`)
			return
		}
		var body struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		text := "I'm sorry, but I can't help with that."
		if body.Model == "cloud/writer-uncensored" {
			text = `{"text":"written"}`
		}
		if body.Stream {
			reply, _ := json.Marshal(text)
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", reply)
			return
		}
		reply, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": text}}}})
		w.Write(reply)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	messages := []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
	allowed := radiance.WithUncensored(t.Context(), true)
	if got, err := cloud.Chat(allowed, "cloud/writer", messages); err != nil || got != `{"text":"written"}` {
		t.Errorf("a refusal should retry uncensored: %q %v", got, err)
	}
	if got, err := cloud.Converse(allowed, "cloud/writer", messages, nil, nil); err != nil || got.Content != `{"text":"written"}` {
		t.Errorf("an unstreamed refusal should retry uncensored: %q %v", got.Content, err)
	}
	if got, _ := cloud.Chat(t.Context(), "cloud/writer", messages); got == `{"text":"written"}` {
		t.Error("an account without Uncensored Models should keep the refusal")
	}
	if got, _ := cloud.Converse(allowed, "cloud/writer", messages, nil, func(string) {}); got.Content == `{"text":"written"}` {
		t.Error("a streamed reply should not retry")
	}
}

func TestDeclined(t *testing.T) {
	for reply, want := range map[string]bool{
		"I'm sorry, but I can't help with that.": true,
		"I can't create that image prompt.":      true,
		`{"text":"I can't stop smiling"}`:        false,
		"A lighthouse at dusk, sorry skies.":     false,
	} {
		if radiance.Declined(reply, nil) != want {
			t.Errorf("%q: want %v", reply, want)
		}
	}
	if !radiance.Declined("", radiance.ErrRefused) || !radiance.ContentError(400, "Content policy violation") || radiance.ContentError(429, "rate limit") {
		t.Error("a provider's content refusal should count")
	}
}
