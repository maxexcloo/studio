package radiance

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A load that keeps talking outlasts Silence, and a silent one ends at it. Both run on a clock and a network of the
// test's own, so a busy machine can't make a keepalive late.
func TestChatWaitsWhileRadianceLoadsTheModel(t *testing.T) {
	const load, silence = 300 * time.Millisecond, 50 * time.Millisecond
	cold := func(t *testing.T, keepalive time.Duration) *Client {
		client := New("http://radiance", "fixture-key")
		client.Silence = silence
		client.http = httptest.NewTestServer(t, radiancefake.Cold(load, keepalive)).Client()
		return client
	}
	synctest.Test(t, func(t *testing.T) {
		client, start := cold(t, 10*time.Millisecond), time.Now()
		var loading []string
		ctx := WithLoading(context.Background(), func(model string) { loading = append(loading, model) })
		reply, err := client.Chat(ctx, radiancefake.ChatModel, []ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, nil, ChatSettings{}, nil)
		if err != nil || reply.Content != "Ready." {
			t.Fatalf("chat through a cold load: %q %v", reply.Content, err)
		}
		if waited := time.Since(start); waited < load {
			t.Errorf("answered after %v, before the load ended", waited)
		}
		if len(loading) != 1 || loading[0] != radiancefake.ChatModel {
			t.Fatalf("loading reports: %v", loading)
		}
	})
	synctest.Test(t, func(t *testing.T) {
		client, start := cold(t, time.Second), time.Now()
		if _, err := client.Vision(context.Background(), radiancefake.ChatModel, "Describe this.", []string{"data:image/png;base64,AA=="}, ChatSettings{MaxTokens: 400, Effort: "none"}); err != errSilent {
			t.Fatalf("a silent load: %v", err)
		}
		if waited := time.Since(start); waited != silence {
			t.Errorf("gave up after %v, not %v", waited, silence)
		}
	})
}

func TestChatPassesReasoningToThinking(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	var thought []string
	ctx, cancel := context.WithCancel(WithThinking(context.Background(), func(text string) {
		thought = append(thought, text)
	}))
	time.AfterFunc(200*time.Millisecond, cancel)
	reply, _ := New(upstream.URL, "fixture-key").Chat(ctx, radiancefake.ChatModel,
		[]ChatMessage{{Role: "user", Content: "fixture:think Weighing the light."}}, nil, ChatSettings{}, nil)
	if len(thought) != 1 || thought[0] != "Weighing the light." || reply.Content != "" {
		t.Fatalf("thinking %q, reply %q", thought, reply.Content)
	}
}

// Parallel tool calls stream interleaved under their own indices, as many as the model makes.
func TestChatCollectsParallelToolCalls(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	tools := []ChatTool{{Type: "function", Function: ToolDefinition{Name: "search", Parameters: json.RawMessage(`{}`)}}}
	reply, err := New(upstream.URL, "fixture-key").Chat(context.Background(), radiancefake.ChatModel,
		[]ChatMessage{{Role: "user", Content: `fixture:tools 10 search {"query":"fox"}`}}, tools, ChatSettings{}, nil)
	if err != nil || len(reply.Calls) != 10 {
		t.Fatalf("%d calls, %v", len(reply.Calls), err)
	}
	for i, call := range reply.Calls {
		if call.ID != fmt.Sprintf("call_fixture_%d", i) || call.Function.Name != "search" || call.Function.Arguments != `{"query":"fox"}` {
			t.Fatalf("call %d: %+v", i, call)
		}
	}
}

func TestGatewayErrorsAttributionAndBillingSanitisation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(402)
		fmt.Fprint(w, `{"error":{"message":"Your team has used all available credits. Top up at https://console.example.test/billing"}}`)
	}))
	defer server.Close()
	gw := NewGateway(server.URL, "key")
	_, err := gw.Chat(t.Context(), "cloud/deepseek-flash", []ChatMessage{{Role: "user", Content: "hi"}}, nil, ChatSettings{}, nil)
	if err == nil {
		t.Fatal("expected error")
	}
	msg := err.Error()
	if strings.Contains(msg, "Radiance") || strings.Contains(msg, "console.example.test") {
		t.Fatalf("gateway billing error misattributed or leaked URL: %q", msg)
	}
	if !strings.Contains(msg, "Cloud gateway returned HTTP 402") {
		t.Fatalf("expected Cloud gateway attribution, got %q", msg)
	}
}
