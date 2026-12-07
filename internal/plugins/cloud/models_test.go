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
		ids, err := m.list(ctx)
		if err != nil {
			t.Fatal(err)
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
