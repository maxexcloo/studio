package chat_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

// Messages sent while a reply runs wait in order for the turns after it, even past a stop; Remove
// drops one, and Steer sends one into the running turn at its next step.
func TestChatQueuesAndSteersMessages(t *testing.T) {
	t.Parallel()
	release, held := make(chan struct{}), make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"chat-fixture","capabilities":{"chat":true,"tools":true}}]}`)
		case "/v1/chat/completions":
			var body struct {
				Messages []struct {
					Role    string
					Content string
				}
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				http.Error(w, "invalid chat", 400)
				return
			}
			last := body.Messages[len(body.Messages)-1]
			// What Chat adds after the person's words changes with each reply.
			last.Content, _, _ = strings.Cut(last.Content, "\n\nFrom Studio, not the person:")
			w.Header().Set("Content-Type", "text/event-stream")
			switch {
			case last.Content == "hold":
				// Holds until released, then calls a tool, so the turn takes another step.
				select {
				case held <- struct{}{}:
				default:
				}
				<-release
				fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"nothing","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n")
			case last.Content == "slow":
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Partial\"},\"finish_reason\":null}]}\n\n")
				w.(http.Flusher).Flush()
				<-r.Context().Done()
			case last.Role == "user":
				apitest.ChatReply(w, "echo "+last.Content)
			default:
				apitest.ChatReply(w, "after a tool")
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	type message struct {
		ID      int64
		Role    string
		Content string
		Queue   string
	}
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"chat-fixture"}`, nil, 201)).ID
	read := func() []message {
		return apitest.ReadJSON[struct{ Messages []message }](t, apitest.Request(t, f, "GET", path, "", nil, 200)).Messages
	}
	send := func(body string) {
		t.Helper()
		apitest.Request(t, f, "POST", path+"/messages", body, nil, 202).Body.Close()
	}
	ev := apitest.Stream(t, f, "")
	turn := func(status string) {
		t.Helper()
		if data := apitest.EventOf(t, ev, "chat.turn").Data; !strings.Contains(string(data), `"status":"`+status+`"`) {
			t.Fatalf("turn: %s, want %s", data, status)
		}
	}
	sent := func() (out []string) {
		for _, m := range read() {
			if m.Queue == "" && (m.Role == "user" || m.Role == "assistant" && m.Content != "") {
				out = append(out, m.Content)
			}
		}
		return out
	}

	send(`{"content":"hold"}`)
	// Until the turn reaches the model, a steered message would still join its first request.
	<-held
	send(`{"content":"first"}`)
	send(`{"content":"dropped"}`)
	send(`{"content":"second"}`)
	send(`{"content":"steered","steer":true}`)
	var queued []message
	for _, m := range read() {
		if m.Queue != "" {
			queued = append(queued, m)
		}
	}
	if len(queued) != 4 || queued[3].Queue != "steer" || queued[0].Queue != "next" {
		t.Fatalf("messages sent mid-reply should wait: %+v", queued)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("%s/messages/%d", path, queued[1].ID), "", nil, 204).Body.Close()
	close(release)
	turn("idle")
	turn("idle")
	turn("idle")
	want := []string{"hold", "steered", "echo steered", "first", "echo first", "second", "echo second"}
	if got := sent(); !slices.Equal(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}

	// Stop ends only the running turn; the queue goes on.
	send(`{"content":"slow"}`)
	apitest.EventOf(t, ev, "chat.delta")
	send(`{"content":"after the stop"}`)
	apitest.Request(t, f, "POST", path+"/stop", "", nil, 202).Body.Close()
	turn("stopped")
	turn("idle")
	if got := sent(); !slices.Equal(got[len(got)-4:], []string{"slow", "Partial", "after the stop", "echo after the stop"}) {
		t.Fatalf("the queue should go on after a stop: %q", got)
	}
}
