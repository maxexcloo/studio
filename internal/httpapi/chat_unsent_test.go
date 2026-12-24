package httpapi_test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A chat's unsent message and the new chat's draft and model are kept on the account, and sending
// the message clears it.
func TestChatKeepsUnsentMessagesOnTheAccount(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "PUT", path+"/draft", `{"unsent":"Half a thought"}`, nil, 204).Body.Close()
	if got := apitest.ReadJSON[struct{ Conversation struct{ Unsent string } }](t, apitest.Request(t, f, "GET", path, "", nil, 200)); got.Conversation.Unsent != "Half a thought" {
		t.Fatalf("unsent message read back as %q", got.Conversation.Unsent)
	}
	apitest.Request(t, f, "PUT", path+"/draft", `{"unsent":"`+strings.Repeat("x", 1<<17+1)+`"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", base+"/missing/draft", `{"unsent":"x"}`, nil, 404).Body.Close()
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Half a thought"}`, nil, 202).Body.Close()
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	if got := apitest.ReadJSON[struct{ Conversation struct{ Unsent string } }](t, apitest.Request(t, f, "GET", path, "", nil, 200)); got.Conversation.Unsent != "" {
		t.Fatalf("a sent message stayed unsent: %q", got.Conversation.Unsent)
	}
	prefs := apitest.ReadJSON[struct{ ChatDraft, ChatModel string }](t, apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatDraft":"Next idea","chatModel":"fixture-chat"}`, nil, 200))
	if prefs.ChatDraft != "Next idea" || prefs.ChatModel != "fixture-chat" {
		t.Fatalf("new chat's draft and model saved as %+v", prefs)
	}
}

// Reset All Settings puts the account's settings back and keeps what isn't one, such as an unsent message.
func TestResetPreferencesKeepsTheUnsentMessage(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatDraft":"Next idea","imageCount":3,"tileCaptions":"always"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/preferences", "", nil, 200).Body.Close()
	got := apitest.ReadJSON[struct {
		ChatDraft    string
		ImageCount   int
		TileCaptions string
	}](t, apitest.Request(t, f, "GET", "/api/preferences", "", nil, 200))
	if got.ChatDraft != "Next idea" || got.ImageCount != 0 || got.TileCaptions != "" {
		t.Fatalf("reset left %+v", got)
	}
}
