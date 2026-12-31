package chat_test

import (
	"net/http/httptest"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// How far a chat was read is kept for the account, tells its other tabs and goes with the chat.
func TestChatReadsFollowTheAccount(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	const base = "/api/plugins/chat"
	id := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base+"/conversations", `{"model":"fixture-chat"}`, nil, 201)).ID
	path := base + "/conversations/" + id
	reads := func() map[string]wire.Read {
		t.Helper()
		return apitest.ReadJSON[map[string]wire.Read](t, apitest.Request(t, f, "GET", base+"/reads", "", nil, 200))
	}
	if got := reads(); got == nil || len(got) != 0 {
		t.Fatalf("a chat never viewed is read: %v", got)
	}
	stream := apitest.Stream(t, f, "")
	apitest.Request(t, f, "PUT", path+"/read", `{"at":5,"message":2}`, nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", path+"/read", `{"at":9,"message":4}`, nil, 204).Body.Close()
	// An earlier look that arrives last, as from another tab, doesn't make the chat unread again.
	apitest.Request(t, f, "PUT", path+"/read", `{"at":7,"message":3}`, nil, 204).Body.Close()
	for _, want := range []string{`{"conversationId":"` + id + `","at":5,"message":2}`, `{"conversationId":"` + id + `","at":9,"message":4}`, `{"conversationId":"` + id + `","at":9,"message":4}`} {
		if got := string(apitest.EventOf(t, stream, "chat.read").Data); got != want {
			t.Errorf("sent %s, want %s", got, want)
		}
	}
	if got := reads(); len(got) != 1 || got[id] != (wire.Read{At: 9, Message: 4}) {
		t.Errorf("read back as %v", got)
	}
	// Its last message may go, which leaves an earlier one last.
	apitest.Request(t, f, "PUT", path+"/read", `{"at":9,"message":3}`, nil, 204).Body.Close()
	if got := reads(); got[id] != (wire.Read{At: 9, Message: 3}) {
		t.Errorf("read back as %v once its last message went", got)
	}

	// Another account's chat is as missing as one that never was.
	apitest.Exec(t, f, `INSERT INTO accounts(id,subject,name,role) VALUES (90,'other','Other','user')`)
	apitest.Exec(t, f, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('theirs',90,'Theirs','m','idle','','',1)`)
	for _, other := range []string{"theirs", "missing"} {
		apitest.Request(t, f, "PUT", base+"/conversations/"+other+"/read", `{"at":1,"message":1}`, nil, 404).Body.Close()
	}
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	if got := reads(); len(got) != 0 {
		t.Errorf("a deleted chat is still read: %v", got)
	}
}
