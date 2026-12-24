package httpapi_test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Searching chats finds the message holding the words and the line they are on.
func TestChatSearchFindsTheMatchingLine(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Two things.\nThe lighthouse KEEPER waved twice."}`, nil, 202).Body.Close()
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	sent := apitest.ReadJSON[struct{ Messages []struct{ ID int64 } }](t, apitest.Request(t, f, "GET", path, "", nil, 200)).Messages[0].ID
	type found struct {
		Items []struct {
			Match *struct {
				MessageID int64
				Line      string
			}
		}
	}
	got := apitest.ReadJSON[found](t, apitest.Request(t, f, "GET", base+"?q=keeper", "", nil, 200))
	if len(got.Items) != 1 || got.Items[0].Match == nil || got.Items[0].Match.MessageID != sent || got.Items[0].Match.Line != "The lighthouse KEEPER waved twice." {
		t.Fatalf("search found %+v", got.Items)
	}
	apitest.Request(t, f, "PUT", path, `{"title":"Harbour","model":"fixture-chat"}`, nil, 200).Body.Close()
	if got = apitest.ReadJSON[found](t, apitest.Request(t, f, "GET", base+"?q=harbour", "", nil, 200)); len(got.Items) != 1 || got.Items[0].Match != nil {
		t.Fatalf("a title match found %+v", got.Items)
	}
	if got = apitest.ReadJSON[found](t, apitest.Request(t, f, "GET", base, "", nil, 200)); len(got.Items) != 1 || got.Items[0].Match != nil {
		t.Fatalf("the list without a search has %+v", got.Items)
	}
}

// A pinned chat heads the list until it is unpinned, and renaming it keeps it pinned; pinning
// leaves its place among the others alone.
func TestChatPinnedChatsHeadTheList(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	var ids []string
	for range 3 {
		id := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
		apitest.Request(t, f, "POST", base+"/"+id+"/messages", `{"content":"Hello"}`, nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
		ids = append(ids, id)
	}
	order := func() string {
		list := apitest.ReadJSON[struct {
			Items []struct {
				ID     string
				Pinned bool
			}
		}](t, apitest.Request(t, f, "GET", base, "", nil, 200))
		var got []string
		for _, c := range list.Items {
			got = append(got, c.ID+map[bool]string{true: "*"}[c.Pinned])
		}
		return strings.Join(got, " ")
	}
	// The oldest chat, pinned, comes first though two others changed after it.
	apitest.Request(t, f, "PUT", base+"/"+ids[0], `{"title":"Kept","model":"fixture-chat","pinned":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", base+"/"+ids[1], `{"title":"Later","model":"fixture-chat"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", base+"/"+ids[2], `{"title":"Last","model":"fixture-chat"}`, nil, 200).Body.Close()
	if got := order(); !strings.HasPrefix(got, ids[0]+"* ") || strings.Count(got, "*") != 1 {
		t.Fatalf("list %s, want %s pinned first", got, ids[0])
	}
	apitest.Request(t, f, "PUT", base+"/"+ids[0], `{"title":"Kept again","model":"fixture-chat"}`, nil, 200).Body.Close()
	if got := order(); !strings.HasPrefix(got, ids[0]+"* ") {
		t.Fatalf("renaming unpinned %s: %s", ids[0], got)
	}
	// Pinning, unpinning and the other settings leave a conversation's place and title alone.
	type conversation struct {
		Title     string
		UpdatedAt int64
		Pinned    bool
	}
	before := apitest.ReadJSON[struct{ Conversation conversation }](t, apitest.Request(t, f, "GET", base+"/"+ids[0], "", nil, 200)).Conversation
	after := apitest.ReadJSON[conversation](t, apitest.Request(t, f, "PUT", base+"/"+ids[0], `{"pinned":false,"thinking":"low","instructions":"Be brief."}`, nil, 200))
	if after.Pinned || after.Title != "Kept again" || after.UpdatedAt != before.UpdatedAt {
		t.Fatalf("unpinning changed %+v to %+v", before, after)
	}
	apitest.Request(t, f, "PUT", base+"/"+ids[0], `{"thinking":"most"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", base+"/"+ids[0], `{"title":" "}`, nil, 400).Body.Close()
	if got := order(); strings.Contains(got, "*") || len(strings.Fields(got)) != 3 {
		t.Fatalf("after unpinning, list %s", got)
	}
}
