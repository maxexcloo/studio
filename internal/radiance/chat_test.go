package radiance

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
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

// Recreate with AI reads images with a resident chat model that reads them, else loads
// assistant-vision-model or the fallback only where its card says it reads images.
func TestLocalVisionChoosesAChatModelThatReadsImages(t *testing.T) {
	model := func(id, state string, image bool) Model {
		m := Model{ID: id, State: state}
		m.Capabilities.Chat, m.Capabilities.ImageInput = true, image
		return m
	}
	text, vision, cold := model("text", "resident", false), model("vision", "resident", true), model("cold-vision", "cold", true)
	for _, c := range []struct {
		assistant *Assistant
		models    []Model
		want      string
	}{
		{&Assistant{}, []Model{text, vision}, "vision"},
		{&Assistant{Vision: "cold-vision"}, []Model{text, cold}, "cold-vision"},
		{&Assistant{Fallback: "cold-vision"}, []Model{cold}, "cold-vision"},
		{&Assistant{Fallback: "text"}, []Model{model("text", "cold", false)}, ""},
		{&Assistant{Vision: "cloud/vision"}, []Model{text}, ""},
	} {
		if got, _ := c.assistant.LocalVision(c.models); got != c.want {
			t.Errorf("%+v over %v chose %q, want %q", c.assistant, c.models, got, c.want)
		}
	}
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
		[]ChatMessage{{Role: "user", Content: "fixture:think Weighing the light."}}, nil, nil)
	if len(thought) != 1 || thought[0] != "Weighing the light." || reply.Content != "" {
		t.Fatalf("thinking %q, reply %q", thought, reply.Content)
	}
}

// A streamed reply stops at 4,096 tokens unless the caller sets its own cap or leaves it uncapped.
func TestChatCapsTheReplyUnlessUncapped(t *testing.T) {
	var sent []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var request map[string]any
		_ = json.Unmarshal(body, &request)
		sent = append(sent, fmt.Sprint(request["max_completion_tokens"]))
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	for _, ctx := range []context.Context{context.Background(), WithMaxTokens(context.Background(), 300), WithMaxTokens(context.Background(), Uncapped)} {
		if _, err := client.Chat(ctx, "m", []ChatMessage{{Role: "user", Content: "Hello"}}, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	if want := []string{"4096", "300", "<nil>"}; !slices.Equal(sent, want) {
		t.Fatalf("caps sent %v, want %v", sent, want)
	}
}
