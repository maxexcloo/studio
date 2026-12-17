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

// A cloud chat model reads images when the gateway lists image among its input modalities, and
// its context is the length the gateway lists.
func TestChatModelsReadImagesAsTheGatewaySays(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[{"id":"cloud/sighted","context_length":131072,"architecture":{"input_modalities":["text","image"]}},
			{"id":"cloud/blind","architecture":{"input_modalities":["text"]}},{"id":"cloud/unstated"},{"id":"grok-imagine-image"}]}`)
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
	got := map[string]string{}
	for _, m := range models {
		got[m.ID] = fmt.Sprint(m.Capabilities.ImageInput, m.MaxModelLen)
	}
	if fmt.Sprint(got) != "map[cloud/blind:false 0 cloud/sighted:true 131072 cloud/unstated:false 0]" {
		t.Fatalf("models: %v", got)
	}
}
