package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// An earlier reply regenerates, and the thread follows the new reply, and a message deletes with its
// reply, or a reply alone.
func TestChatRegeneratesAndDeletesReplies(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	idle := func() {
		t.Helper()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
	}
	type message struct {
		ID      int64
		Role    string
		Content string
	}
	read := func() []message {
		return apitest.ReadJSON[struct{ Messages []message }](t, apitest.Request(t, f, "GET", path, "", nil, 200)).Messages
	}
	contents := func() []string {
		out := []string{}
		for _, m := range read() {
			out = append(out, m.Content)
		}
		return out
	}
	for _, content := range []string{"one", "fixture:reply Two.", "fixture:reply Three."} {
		apitest.Request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":%q}`, content), nil, 202).Body.Close()
		idle()
	}
	messages := read()

	apitest.Request(t, f, "POST", path+"/regenerate", `{"messageId":999999}`, nil, 400).Body.Close()
	apitest.Request(t, f, "POST", path+"/regenerate", fmt.Sprintf(`{"messageId":%d}`, messages[2].ID), nil, 202).Body.Close()
	idle()
	if got, want := contents(), []string{"one", "A deterministic Studio fixture reply.", "fixture:reply Two.", "Two."}; !slices.Equal(got, want) {
		t.Fatalf("retrying an earlier user message should show its new reply: %q", got)
	}
	messages = read()
	apitest.Request(t, f, "POST", path+"/regenerate", fmt.Sprintf(`{"messageId":%d}`, messages[3].ID), nil, 202).Body.Close()
	idle()
	if got, want := contents(), []string{"one", "A deterministic Studio fixture reply.", "fixture:reply Two.", "Two."}; !slices.Equal(got, want) {
		t.Fatalf("regenerating an earlier reply should show the new one: %q", got)
	}

	messages = read()
	apitest.Request(t, f, "DELETE", fmt.Sprintf("%s/messages/%d", path, messages[1].ID), "", nil, 204).Body.Close()
	if deleted := apitest.EventOf(t, ev, "chat.messages.deleted").Data; !strings.Contains(string(deleted), fmt.Sprintf(`"ids":[%d]`, messages[1].ID)) {
		t.Fatalf("deleted %s", deleted)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("%s/messages/%d", path, messages[2].ID), "", nil, 204).Body.Close()
	if got, want := contents(), []string{"one"}; !slices.Equal(got, want) {
		t.Fatalf("a deleted message should take its reply: %q", got)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("%s/messages/%d", path, messages[2].ID), "", nil, 400).Body.Close()
}
