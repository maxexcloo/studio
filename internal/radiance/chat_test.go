package radiance

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestChatWaitsWhileRadianceLoadsTheModel(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.Cold(300*time.Millisecond, 10*time.Millisecond))
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	client.Silence = 50 * time.Millisecond
	var loading []string
	ctx := WithLoading(context.Background(), func(model string) { loading = append(loading, model) })
	reply, err := client.Chat(ctx, radiancefake.ChatModel, []ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, nil, nil)
	if err != nil || reply.Content != "Ready." {
		t.Fatalf("chat through a cold load: %q %v", reply.Content, err)
	}
	if len(loading) != 1 || loading[0] != radiancefake.ChatModel {
		t.Fatalf("loading reports: %v", loading)
	}

	silent := httptest.NewServer(radiancefake.Cold(300*time.Millisecond, time.Second))
	defer silent.Close()
	client = New(silent.URL, "fixture-key")
	client.Silence = 50 * time.Millisecond
	if _, err := client.Vision(context.Background(), radiancefake.ChatModel, "Describe this.", []string{"data:image/png;base64,AA=="}); err != errSilent {
		t.Fatalf("a silent load: %v", err)
	}
}
