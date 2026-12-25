package cloud

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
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

// Chat lists the gateway's cloud/ aliases that write only text, with the images they read and their
// context, and none of the providers' models behind them. An alias stating no output modalities is
// listed, since the gateway lists Studio only chat models.
func TestChatModelsAreTheGatewaysTextAliases(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
			{"id":"cloud/sighted","context_length":131072,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
			{"id":"cloud/plain"},{"id":"cloud/image"},
			{"id":"cloud/painter","architecture":{"output_modalities":["image","text"]}},
			{"id":"openai/gpt-4.1"},{"id":"opencode-zen/kimi-k3","architecture":{"output_modalities":["text"]}},
			{"id":"local/qwen"}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	models, err := cloud.Models(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, m := range models {
		got = append(got, fmt.Sprint(m.ID, " ", m.Capabilities.ImageInput, " ", m.MaxModelLen))
	}
	want := "[cloud/image false 0 cloud/plain false 0 cloud/sighted true 131072]"
	if fmt.Sprint(got) != want {
		t.Fatalf("models: %v", got)
	}
}

// Similar and Taste share one model, so only one that embeds both text and images is offered, and
// only to administrators.
func TestEmbeddingModelsReadTextAndImages(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
			{"id":"cloud/both-embed","architecture":{"input_modalities":["text","image"],"output_modalities":["embeddings"]}},
			{"id":"cloud/words-embed","architecture":{"input_modalities":["text"],"output_modalities":["embeddings"]}},
			{"id":"cloud/chatty","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
			{"id":"provider/both-embed","architecture":{"input_modalities":["text","image"],"output_modalities":["embeddings"]}},
			{"id":"cloud/plain"}]}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	shared, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	c := &cloud{embedders: shared.Embedders}
	for role, want := range map[string]string{
		store.Administrator: `{"data":[{"id":"cloud/both-embed","name":"Both Embed"}]}`,
		"user":              "Administrator access required",
	} {
		w := httptest.NewRecorder()
		c.embeddingModels(w, httptest.NewRequest("GET", "/", nil), store.Account{Role: role})
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: %s", role, w.Body)
		}
	}
	models, err := shared.Models(t.Context())
	if err != nil || len(models) != 2 {
		t.Fatalf("an embedding model was offered for chat: %+v %v", models, err)
	}
}
