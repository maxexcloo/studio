package cloud

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

func TestGatewayModelsServeTheKeptListWhileRefreshing(t *testing.T) {
	served := make(chan string, 1)
	served <- "grok-imagine-image"
	gate := make(chan struct{})
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := <-served
		if id != "grok-imagine-image" {
			<-gate
		}
		fmt.Fprintf(w, `{"data":[{"id":%q}]}`, id)
	}))
	defer gateway.Close()
	client, err := remote.New(gateway.URL, "key", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	m := &gatewayModels{client: client}
	ctx := context.Background()
	list := func() string {
		t.Helper()
		models, err := m.list(ctx)
		if err != nil {
			t.Fatal(err)
		}
		ids := []string{}
		for _, model := range models {
			ids = append(ids, model.ID)
		}
		return fmt.Sprint(ids)
	}
	if got := list(); got != "[grok-imagine-image]" {
		t.Fatalf("first list: %s", got)
	}
	// A list a minute old comes back at once while the gateway is still answering its refresh.
	m.mu.Lock()
	m.at = m.at.Add(-time.Minute)
	m.mu.Unlock()
	served <- "grok-imagine-video"
	if got := list(); got != "[grok-imagine-image]" {
		t.Fatalf("stale list: %s", got)
	}
	close(gate)
	for deadline := time.Now().Add(5 * time.Second); list() != "[grok-imagine-video]"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the refreshed list never arrived")
		}
	}
}

// Chat lists the gateway's models that write only text, as the gateway names them, with their maker,
// the images they read and their context. Most entries state no output modalities: those are
// listed unless their ID names another kind. A dated snapshot of a model also listed undated is
// left out.
func TestChatModelsAreTheGatewaysTextModels(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
			{"id":"cloud/sighted","context_length":131072,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
			{"id":"openai/gpt-4.1","normalized_name":"GPT 4.1","name":"gpt-4.1","owned_by":"openai"},
			{"id":"openai/gpt-4.1-2025-04-14","owned_by":"openai"},
			{"id":"deploy/deepseek-v4-1017","owned_by":"deepseek"},
			{"id":"opencode-zen/kimi-k3","architecture":{"output_modalities":["text"]}},
			{"id":"openrouter/maker/painter","architecture":{"output_modalities":["image","text"]}},
			{"id":"openai/gpt-4o-mini-tts"},{"id":"openai/gpt-4o-transcribe"},{"id":"openai/gpt-realtime-mini"},
			{"id":"openai/text-embedding-3-small"},{"id":"cliproxy-grok/grok-imagine-video"},{"id":"openai/gpt-image-2"},
			{"id":"opencode-zen/seedance-2.5"},{"id":"openai/omni-moderation-latest"},{"id":"openai/gpt-5-search-api"},
			{"id":"local/qwen"}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, err := chatGateway{URL: gateway.URL, Key: "STUDIO_TEST_CHAT_KEY"}.cloud()
	if err != nil {
		t.Fatal(err)
	}
	models, err := cloud.Models(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, m := range models {
		got = append(got, fmt.Sprint(m.ID, " ", m.Metadata.Name, " ", m.Owner, " ", m.Capabilities.ImageInput, " ", m.MaxModelLen))
	}
	want := "[cloud/deploy/deepseek-v4-1017  deepseek false 0 cloud/openai/gpt-4.1 GPT 4.1 openai false 0 " +
		"cloud/opencode-zen/kimi-k3   false 0 cloud/sighted   true 131072]"
	if fmt.Sprint(got) != want {
		t.Fatalf("models: %v", got)
	}
}
