package chat_test

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/characters"
)

type openedThread struct {
	Conversation struct {
		ID, Title, Model, Status, Thinking, Variety, Instructions, FallbackModel string
		Temperature, TopP                                                        *float64
		Servers                                                                  []string
		Characters                                                               []int64
	}
	Messages []struct {
		ID                                   int64
		Role, Turn, Content, Queue, TimeZone string
		Images                               []int64
		Files                                []struct{ ID int64 }
	}
	NextAfter, NextBefore int64
}

// A long chat opens on its newest messages and reads back from there, each page starting where a
// turn does, while paging on from the first message still works.
func TestChatPagesBackFromItsNewestMessages(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/chat/conversations"
	id := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	path := base + "/" + id
	// Eighty turns of a message, a call, its result and a reply, then one queued message.
	apitest.Exec(t, f, fmt.Sprintf(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<319)
		INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,parent)
		SELECT 1000+i,'%s','t'||(i/4),CASE i%%4 WHEN 0 THEN 'user' WHEN 2 THEN 'tool' ELSE 'assistant' END,'m'||i,
			CASE i%%4 WHEN 1 THEN '{"tool_calls":[{"id":"c","type":"function","function":{"name":"search","arguments":"{}"}}]}' WHEN 2 THEN '{"tool_call_id":"c"}' ELSE '{}' END,
			iif(i=0,0,999+i) FROM n`, id))
	apitest.Exec(t, f, fmt.Sprintf(`UPDATE chat_conversations SET head=1319 WHERE id='%s'`, id))
	apitest.Exec(t, f, fmt.Sprintf(`INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,queue) VALUES (2000,'%s','t79','user','waits','{}','next')`, id))
	read := func(query string) openedThread {
		t.Helper()
		return apitest.ReadJSON[openedThread](t, apitest.Request(t, f, "GET", path+query, "", nil, 200))
	}

	var ids []int64
	before, pages := int64(0), 0
	for {
		page := read(fmt.Sprint("?before=", before))
		pages++
		sent := page.Messages
		if before == 0 {
			if last := sent[len(sent)-1]; last.ID != 2000 || last.Queue != "next" {
				t.Fatalf("the newest page ends with %+v", last)
			}
			sent = sent[:len(sent)-1]
		}
		if len(sent) > 100 || sent[0].Role != "user" || page.NextAfter != 0 {
			t.Fatalf("a page of %d starts with %+v", len(sent), sent[0])
		}
		var own []int64
		for _, m := range sent {
			own = append(own, m.ID)
		}
		ids = append(own, ids...)
		if before = page.NextBefore; before == 0 {
			break
		}
		if before != sent[0].ID {
			t.Fatalf("reads back from %d after a page from %d", before, sent[0].ID)
		}
	}
	if pages != 4 || len(ids) != 320 || !slices.IsSorted(ids) || ids[0] != 1000 || ids[319] != 1319 {
		t.Fatalf("%d pages gave %d messages, %d to %d", pages, len(ids), ids[0], ids[len(ids)-1])
	}

	first := read("")
	if len(first.Messages) != 100 || first.Messages[0].ID != 1000 || first.NextAfter != 1099 || first.NextBefore != 0 {
		t.Fatalf("the first page holds %d to %d", len(first.Messages), first.NextAfter)
	}
	if second := read("?after=1099"); second.Messages[0].ID != 1100 || second.NextAfter != 1199 {
		t.Fatalf("the second page starts at %d", second.Messages[0].ID)
	}
	for _, query := range []string{"?before=x", "?before=-1", "?after=1&before=1"} {
		apitest.Request(t, f, "GET", path+query, "", nil, 400).Body.Close()
	}
}

// One request makes a chat with everything set and its first message sent, under the ID the
// browser gave it.
func TestChatStartsInOneRequest(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ada := apitest.ReadJSON[characters.Character](t, apitest.Request(t, f, "POST", "/api/characters", `{"name":"Ada","appearance":"a cook"}`, nil, 200)).ID
	base := "/api/plugins/chat/conversations"
	id := "ABCDEFGHIJKLMNOPQRSTUVWX23"
	body := fmt.Sprintf(`{"id":%q,"title":"Kites","model":"fixture-chat","instructions":" Be brief. ","thinking":"low","variety":"high","temperature":0.5,"topP":0.9,
		"fallbackModel":"fixture-chat","servers":["home"],"characters":[%d],"message":{"content":" fixture:reply Hello. ","timeZone":"Australia/Sydney"}}`, id, ada)
	ev := apitest.Stream(t, f, "")
	made := apitest.ReadJSON[struct{ ID, Status string }](t, apitest.Request(t, f, "POST", base, body, nil, 201))
	if made.ID != id || made.Status != "running" {
		t.Fatalf("made %+v", made)
	}
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	got := apitest.ReadJSON[openedThread](t, apitest.Request(t, f, "GET", base+"/"+id, "", nil, 200))
	c := got.Conversation
	if c.Instructions != "Be brief." || c.Thinking != "low" || c.Variety != "high" || c.Temperature == nil || *c.Temperature != 0.5 || c.TopP == nil || *c.TopP != 0.9 ||
		c.FallbackModel != "fixture-chat" || !slices.Equal(c.Servers, []string{"home"}) || !slices.Equal(c.Characters, []int64{ada}) {
		t.Fatalf("set up as %+v", c)
	}
	if len(got.Messages) != 2 || got.Messages[0].Content != "fixture:reply Hello." || got.Messages[0].TimeZone != "Australia/Sydney" || got.Messages[1].Content != "Hello." {
		t.Fatalf("said %+v", got.Messages)
	}
	// The same ID never starts a second chat, nor adds to the first.
	apitest.Request(t, f, "POST", base, body, nil, 409).Body.Close()
}

// A chat whose settings or first message are refused is never made, so sending it again can.
func TestChatRefusedAtTheStartIsNotMade(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/chat/conversations"
	id := "ABCDEFGHIJKLMNOPQRSTUVWX22"
	pdf := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/files?name=a.pdf", "%PDF-1.4\n%%EOF\n", nil, 201)).ID
	for name, rest := range map[string]string{
		"an empty message":        `"message":{"content":" "}`,
		"a PDF it can't read":     fmt.Sprintf(`"message":{"content":"Read this","files":[%d]}`, pdf),
		"thinking it can't do":    `"thinking":"hardest"`,
		"someone else's picture":  `"message":{"content":"Look","images":[999]}`,
		"a character not its own": `"characters":[999],"message":{"content":"Hi"}`,
	} {
		apitest.Request(t, f, "POST", base, fmt.Sprintf(`{"id":%q,"model":"fixture-chat",%s}`, id, rest), nil, 400).Body.Close()
		if body := apitest.Request(t, f, "GET", base+"/"+id, "", nil, 404); body != nil {
			body.Body.Close()
		}
		if t.Failed() {
			t.Fatal(name)
		}
	}
	apitest.Request(t, f, "POST", base, `{"id":"short","model":"fixture-chat"}`, nil, 400).Body.Close()
	// Its file stays for the next try.
	apitest.Request(t, f, "GET", fmt.Sprint("/api/plugins/chat/files/", pdf), "", nil, 200).Body.Close()
	apitest.Request(t, f, "POST", base, fmt.Sprintf(`{"id":%q,"model":"fixture-chat","message":{"content":"Hi"}}`, id), nil, 201).Body.Close()
}
