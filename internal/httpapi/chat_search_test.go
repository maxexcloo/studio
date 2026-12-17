package httpapi_test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Searching chats finds the message holding the words and the line they are on.
func TestChatSearchFindsTheMatchingLine(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	request(t, f, "POST", path+"/messages", `{"content":"Two things.\nThe lighthouse KEEPER waved twice."}`, nil, 202).Body.Close()
	for !strings.Contains(string(eventOf(t, ev, "chat.turn").data), `"status":"idle"`) {
	}
	sent := readJSON[struct{ Messages []struct{ ID int64 } }](t, request(t, f, "GET", path, "", nil, 200)).Messages[0].ID
	type found struct {
		Items []struct {
			Match *struct {
				MessageID int64
				Line      string
			}
		}
	}
	got := readJSON[found](t, request(t, f, "GET", base+"?q=keeper", "", nil, 200))
	if len(got.Items) != 1 || got.Items[0].Match == nil || got.Items[0].Match.MessageID != sent || got.Items[0].Match.Line != "The lighthouse KEEPER waved twice." {
		t.Fatalf("search found %+v", got.Items)
	}
	request(t, f, "PUT", path, `{"title":"Harbour","model":"fixture-chat"}`, nil, 200).Body.Close()
	if got = readJSON[found](t, request(t, f, "GET", base+"?q=harbour", "", nil, 200)); len(got.Items) != 1 || got.Items[0].Match != nil {
		t.Fatalf("a title match found %+v", got.Items)
	}
	if got = readJSON[found](t, request(t, f, "GET", base, "", nil, 200)); len(got.Items) != 1 || got.Items[0].Match != nil {
		t.Fatalf("the list without a search has %+v", got.Items)
	}
}
