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
	reply, err := Ask(ctx, client, radiancefake.ChatModel, []ChatMessage{{Role: "user", Content: "fixture:reply Ready."}}, nil, nil)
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
	if _, err := See(context.Background(), client, radiancefake.ChatModel, "Describe this.", []string{"data:image/png;base64,AA=="}); err != errSilent {
		t.Fatalf("a silent load: %v", err)
	}
}

// Recreate With AI reads images with a resident chat model that reads them, else loads
// the Text or Background Text model only where its card says it reads images.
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
		ctx       context.Context
		waiting   bool
		want      string
	}{
		{&Assistant{}, []Model{text, vision}, t.Context(), true, "vision"},
		{&Assistant{Model: "cold-vision"}, []Model{text, cold}, t.Context(), true, "cold-vision"},
		{&Assistant{Away: "cold-vision"}, []Model{cold}, t.Context(), true, "cold-vision"},
		{&Assistant{Away: "text"}, []Model{model("text", "cold", false)}, t.Context(), true, ""},
		{&Assistant{Model: "cloud/vision"}, []Model{text}, t.Context(), true, ""},
		{&Assistant{Model: "cold-vision", Away: "cold-vision"}, []Model{text, cold}, t.Context(), false, ""},
		{&Assistant{Away: "cold-vision", Unattended: func(context.Context) bool { return true }}, []Model{text, cold}, WithBackground(t.Context()), false, "cold-vision"},
	} {
		if got, _ := c.assistant.LocalVision(c.ctx, c.models, c.waiting); got != c.want {
			t.Errorf("%+v over %v (waiting=%v) chose %q, want %q", c.assistant, c.models, c.waiting, got, c.want)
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
	reply, _ := Ask(ctx, New(upstream.URL, "fixture-key"), radiancefake.ChatModel,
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
	for _, ctx := range []context.Context{context.Background(), WithJob(context.Background(), "run-name"), WithoutCap(context.Background())} {
		if _, err := Ask(ctx, client, "m", []ChatMessage{{Role: "user", Content: "Hello"}}, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	if want := []string{"4096", "300", "<nil>"}; !slices.Equal(sent, want) {
		t.Fatalf("caps sent %v, want %v", sent, want)
	}
}

// Parallel tool calls stream interleaved under their own indices, as many as the model makes.
func TestChatCollectsParallelToolCalls(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	tools := []ChatTool{{Type: "function", Function: ToolDefinition{Name: "search", Parameters: json.RawMessage(`{}`)}}}
	reply, err := Ask(context.Background(), New(upstream.URL, "fixture-key"), radiancefake.ChatModel,
		[]ChatMessage{{Role: "user", Content: `fixture:tools 10 search {"query":"fox"}`}}, tools, nil)
	if err != nil || len(reply.Calls) != 10 {
		t.Fatalf("%d calls, %v", len(reply.Calls), err)
	}
	for i, call := range reply.Calls {
		if call.ID != fmt.Sprintf("call_fixture_%d", i) || call.Function.Name != "search" || call.Function.Arguments != `{"query":"fox"}` {
			t.Fatalf("call %d: %+v", i, call)
		}
	}
}

// A look at a picture goes at its job's own temperature, 0 among them, unless its caller sets one, and at the model's
// where the job has none.
func TestSeeSendsTheJobsTemperature(t *testing.T) {
	t.Parallel()
	var sent map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&sent)
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"{}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	client := New(upstream.URL, "")
	check := WithJob(t.Context(), "character-check")
	for name, c := range map[string]struct {
		ctx  context.Context
		want any
	}{"a check": {check, 0.0}, "a caller's own": {WithSampling(check, new(0.4), nil), 0.4}, "a caption": {WithJob(t.Context(), "caption"), nil}} {
		if _, err := See(c.ctx, client, "vis", "Look.", nil); err != nil || sent["temperature"] != c.want {
			t.Errorf("%s: sent at %v, want %v: %v", name, sent["temperature"], c.want, err)
		}
	}
}

func TestSeePlacesImageFirstAndRequestsJSONWhenSupported(t *testing.T) {
	var body map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"vis","state":"resident","capabilities":{"chat":true,"image":true,"grammar":true}}]}`)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"{}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	client := New(upstream.URL, "")
	if _, err := See(WithJSONObject(t.Context()), client, "vis", "Check image", []string{"data:image/png;base64,AA=="}); err != nil {
		t.Fatal(err)
	}
	msgs := body["messages"].([]any)
	parts := msgs[0].(map[string]any)["content"].([]any)
	if len(parts) != 2 || parts[0].(map[string]any)["type"] != "image_url" || parts[1].(map[string]any)["type"] != "text" {
		t.Fatalf("expected image_url before text, got %+v", parts)
	}
	rf, _ := body["response_format"].(map[string]any)
	if rf["type"] != "json_object" {
		t.Fatalf("expected response_format json_object, got %+v", body["response_format"])
	}
}

// A whole reply Radiance ends for another model is asked for once more, unless it is background
// work, which waits its turn again; a full queue, with the same code, is not taken for one.
func TestChatAsksAgainOnceAfterItsModelMadeWay(t *testing.T) {
	const left, full = "this model is stopping or leaving its cards; send the request again", "the admission queue is full; retry after 1 s"
	event := func(message string) string {
		return fmt.Sprintf(`{"error":{"message":%q,"type":"rate_limit_error","code":"server_overloaded"}}`, message)
	}
	for name, test := range map[string]struct {
		message    string
		cuts       int
		refused    bool
		background bool
		calls      int
		madeWay    bool
	}{
		"once":       {left, 1, false, false, 2, false},
		"refused":    {left, 1, true, false, 2, false},
		"twice":      {left, 9, false, false, 2, true},
		"background": {left, 9, false, true, 1, true},
		"full":       {full, 9, false, false, 1, false},
	} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls++
				switch {
				case calls > test.cuts:
					fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Ready.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
				case test.refused:
					w.WriteHeader(http.StatusTooManyRequests)
					fmt.Fprint(w, event(test.message))
				default:
					fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Re\"},\"finish_reason\":null}]}\n\ndata: %s\n\ndata: [DONE]\n\n", event(test.message))
				}
			}))
			defer server.Close()
			ctx := t.Context()
			if test.background {
				ctx = WithBackground(ctx)
			}
			ask := map[string]func() (string, error){
				"Chat": func() (string, error) {
					reply, err := Ask(ctx, New(server.URL, ""), "m", []ChatMessage{{Role: "user", Content: "Hi"}}, nil, nil)
					return reply.Content, err
				},
				"Vision": func() (string, error) { return See(ctx, New(server.URL, ""), "m", "Describe this.", nil) },
			}
			for kind, ask := range ask {
				calls = 0
				reply, err := ask()
				if calls != test.calls || MadeWay(err) != test.madeWay || Busy(err) != test.madeWay || err == nil && reply != "Ready." {
					t.Errorf("%s: %q, %v after %d calls", kind, reply, err, calls)
				}
			}
		})
	}
}
