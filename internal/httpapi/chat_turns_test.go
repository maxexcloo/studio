package httpapi_test

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

// A chat turn sends a message's images to a model that reads them, stops on request keeping what
// it wrote, and reruns after a regenerate or an edit, removing the messages it replaces.
func TestChatTurnsCarryImagesStopAndRerun(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"chat-fixture","capabilities":{"chat":true,"image":true}},
				{"id":"other-chat","capabilities":{"chat":true,"image":true}},{"id":"blind-chat","capabilities":{"chat":true}}]}`)
		case "/v1/chat/completions":
			var body struct {
				Model    string
				Messages []struct{ Content json.RawMessage }
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				http.Error(w, "invalid chat", 400)
				return
			}
			last := string(body.Messages[len(body.Messages)-1].Content)
			if last == `"slow"` {
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Partial\"},\"finish_reason\":null}]}\n\n")
				w.(http.Flusher).Flush()
				<-r.Context().Done()
				return
			}
			switch last {
			case `"cut"`:
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Half\"},\"finish_reason\":null}]}\n\n")
				return
			case `"busy"`:
				http.Error(w, `{"error":{"message":"the model is busy"}}`, http.StatusServiceUnavailable)
				return
			case `"long"`:
				http.Error(w, `{"error":{"message":"the KV cache cannot hold this prompt; try a shorter prompt"}}`, http.StatusBadRequest)
				return
			}
			chatReply(w, fmt.Sprintf("%s read %d images", body.Model, strings.Count(last, `"url":"data:image/webp;base64,`)))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	var images []int64
	for _, key := range []string{"first", "second"} {
		item, err := f.files.Ingest(t.Context(), key, media.Input{Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png", Origin: "upload", Width: 1, Height: 1},
			Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(png)))})
		if err != nil {
			t.Fatal(err)
		}
		images = append(images, item.ID)
	}
	type message struct {
		ID      int64
		Role    string
		Content string
		Images  []int64
	}
	type history struct {
		Conversation struct{ Model string }
		Messages     []message
	}
	base := "/api/plugins/chat/conversations"
	start := func(model string) string {
		return base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, fmt.Sprintf(`{"model":%q}`, model), nil, 201)).ID
	}
	path := start("chat-fixture")
	read := func() history { return readJSON[history](t, request(t, f, "GET", path, "", nil, 200)) }
	ev := stream(t, f, "")
	turn := func(status string) {
		t.Helper()
		if data := eventOf(t, ev, "chat.turn").data; !strings.Contains(string(data), `"status":"`+status+`"`) {
			t.Fatalf("turn: %s", data)
		}
	}
	reply := func(want string) history {
		t.Helper()
		turn("idle")
		h := read()
		if got := h.Messages[len(h.Messages)-1]; got.Role != "assistant" || got.Content != want {
			t.Fatalf("reply %+v, want %q", got, want)
		}
		return h
	}
	refused := func(method, path, body string) {
		t.Helper()
		if out := readJSON[map[string]string](t, request(t, f, method, path, body, nil, 400)); out["field"] != "images" {
			t.Fatalf("refusal: %+v", out)
		}
	}

	request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":"look","images":[%d,%d]}`, images[0], images[1]), nil, 202).Body.Close()
	if h := reply("chat-fixture read 2 images"); !slices.Equal(h.Messages[0].Images, images) {
		t.Fatalf("the user message should keep its images: %+v", h.Messages)
	}
	refused("POST", start("blind-chat")+"/messages", fmt.Sprintf(`{"content":"look","images":[%d]}`, images[0]))
	refused("POST", path+"/messages", `{"content":"look","images":[999]}`)

	request(t, f, "POST", path+"/stop", "", nil, 409).Body.Close()
	request(t, f, "POST", path+"/messages", `{"content":"slow"}`, nil, 202).Body.Close()
	eventOf(t, ev, "chat.delta")
	// A conversation can't be renamed or deleted while it replies.
	request(t, f, "PUT", path, `{"title":"Renamed","model":"chat-fixture"}`, nil, 409).Body.Close()
	request(t, f, "DELETE", path, "", nil, 409).Body.Close()
	request(t, f, "POST", path+"/stop", "", nil, 202).Body.Close()
	turn("stopped")
	h := read()
	partial := h.Messages[len(h.Messages)-1]
	if partial.Content != "Partial" || len(h.Messages) != 4 {
		t.Fatalf("a stopped reply should keep its partial text: %+v", h.Messages)
	}

	// A reply that ends early keeps what it wrote and says why it failed, as does a refusal.
	for _, c := range []struct{ content, why, kept string }{
		{"cut", "Radiance stopped this reply", "Half"},
		{"busy", "The model is busy", "busy"},
		{"long", "Too long for this model", "long"},
	} {
		request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":%q}`, c.content), nil, 202).Body.Close()
		if data := eventOf(t, ev, "chat.turn").data; !strings.Contains(string(data), `"error":"`+c.why+`"`) {
			t.Fatalf("%s: %s", c.content, data)
		}
		if got := read().Messages; got[len(got)-1].Content != c.kept {
			t.Fatalf("%s should end on %q: %+v", c.content, c.kept, got)
		}
	}

	request(t, f, "PUT", fmt.Sprintf("%s/messages/%d", path, partial.ID), `{"content":"edited"}`, nil, 400).Body.Close()
	request(t, f, "PUT", fmt.Sprintf("%s/messages/%d", path, h.Messages[2].ID), fmt.Sprintf(`{"content":"edited","images":[%d]}`, images[0]), nil, 202).Body.Close()
	if removed := eventOf(t, ev, "chat.messages.removed").data; string(removed) != fmt.Sprintf(`{"after":%d,"conversationId":%q}`, h.Messages[1].ID, strings.TrimPrefix(path, base+"/")) {
		t.Fatalf("edit removed %s", removed)
	}
	h = reply("chat-fixture read 1 images")
	edited := h.Messages[2]
	if len(h.Messages) != 4 || edited.Content != "edited" || edited.ID <= partial.ID {
		t.Fatalf("an edit should replace the message and what followed: %+v", h.Messages)
	}

	refused("POST", path+"/regenerate", `{"model":"blind-chat"}`)
	request(t, f, "POST", path+"/regenerate", `{"model":"other-chat"}`, nil, 202).Body.Close()
	if removed := eventOf(t, ev, "chat.messages.removed").data; !strings.Contains(string(removed), fmt.Sprintf(`"after":%d`, edited.ID)) {
		t.Fatalf("regenerate removed %s", removed)
	}
	if h = reply("other-chat read 1 images"); len(h.Messages) != 4 || h.Conversation.Model != "other-chat" {
		t.Fatalf("regenerate should rerun the last turn on the new model: %+v", h)
	}

	// A message or an edit may name the model to answer on, as when the conversation's is gone.
	request(t, f, "POST", path+"/messages", `{"content":"again","model":"chat-fixture"}`, nil, 202).Body.Close()
	if h = reply("chat-fixture read 0 images"); h.Conversation.Model != "chat-fixture" {
		t.Fatalf("a message should answer on the model it names: %+v", h.Conversation)
	}
	request(t, f, "PUT", fmt.Sprintf("%s/messages/%d", path, h.Messages[len(h.Messages)-2].ID), `{"content":"again","model":"other-chat"}`, nil, 202).Body.Close()
	eventOf(t, ev, "chat.messages.removed")
	if h = reply("other-chat read 0 images"); h.Conversation.Model != "other-chat" {
		t.Fatalf("an edit should answer on the model it names: %+v", h.Conversation)
	}

	// A conversation whose model has gone still renames, and answers on another.
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE chat_conversations SET model='gone-chat'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PUT", path, `{"title":"Renamed","model":"gone-chat"}`, nil, 200).Body.Close()
	request(t, f, "POST", path+"/messages", `{"content":"again"}`, nil, 400).Body.Close()
	request(t, f, "POST", path+"/messages", `{"content":"again","model":"chat-fixture"}`, nil, 202).Body.Close()
	reply("chat-fixture read 0 images")
}
