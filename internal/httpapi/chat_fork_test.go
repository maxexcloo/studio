package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Forking a chat at a message copies the messages up to it, with the results of its tool calls,
// into a new chat on the same model, leaving the original as it was.
func TestChatForksAtAMessage(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	request(t, f, "PUT", path, `{"title":"Planning","model":"fixture-chat"}`, nil, 200).Body.Close()
	for _, content := range []string{"fixture:tool", "fixture:reply Second."} {
		request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":%q}`, content), nil, 202).Body.Close()
		for !strings.Contains(string(eventOf(t, ev, "chat.turn").data), `"status":"idle"`) {
		}
	}
	type history struct {
		Conversation struct{ ID, Title, Model string }
		Messages     []struct {
			ID   int64
			Role string
		}
	}
	roles := func(h history) []string {
		out := []string{}
		for _, m := range h.Messages {
			out = append(out, m.Role)
		}
		return out
	}
	original := readJSON[history](t, request(t, f, "GET", path, "", nil, 200))
	if want := []string{"user", "assistant", "tool", "assistant", "user", "assistant"}; !slices.Equal(roles(original), want) {
		t.Fatalf("roles %v, want %v", roles(original), want)
	}

	forked := readJSON[struct{ ID, Title, Model string }](t, request(t, f, "POST", path+"/fork", fmt.Sprintf(`{"messageId":%d}`, original.Messages[1].ID), nil, 201))
	if forked.Title != "Planning (fork)" || forked.Model != "fixture-chat" {
		t.Fatalf("fork %+v", forked)
	}
	copied := readJSON[history](t, request(t, f, "GET", base+"/"+forked.ID, "", nil, 200))
	if want := []string{"user", "assistant", "tool"}; !slices.Equal(roles(copied), want) {
		t.Fatalf("a fork at a tool call should keep its result: %v", roles(copied))
	}
	if again := readJSON[history](t, request(t, f, "GET", path, "", nil, 200)); len(again.Messages) != len(original.Messages) {
		t.Fatalf("forking should leave the original as it was: %v", roles(again))
	}
	request(t, f, "POST", path+"/fork", fmt.Sprintf(`{"messageId":%d}`, original.Messages[2].ID), nil, 400).Body.Close()
}
