package shares_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

type chatLink struct{ ChatID, Title, URL string }

type sharedChat struct {
	Title    string
	Messages []struct {
		Role, Text string
		Media      []struct{ ID int64 }
	}
}

// chatStudio is a Studio with Chat and Shares, and what talks to a chat there and waits for its reply.
func chatStudio(t *testing.T) (f apitest.Fixture, start func(title string) string, say func(chat, body string)) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f = apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "shares": shares.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "shares": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	events := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	start = func(title string) string {
		id := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base,
			`{"model":"fixture-chat","instructions":"Standing instruction"}`, nil, 201)).ID
		apitest.Request(t, f, "PUT", base+"/"+id, fmt.Sprintf(`{"title":%q}`, title), nil, 200).Body.Close()
		return id
	}
	say = func(chat, body string) {
		t.Helper()
		method, path := "POST", base+"/"+chat+"/messages"
		if message, ok := strings.CutPrefix(body, "edit:"); ok {
			var id string
			id, body, _ = strings.Cut(message, ":")
			method, path = "PUT", path+"/"+id
		}
		apitest.Request(t, f, method, path, body, nil, 202).Body.Close()
		for !strings.Contains(string(apitest.EventOf(t, events, "chat.turn").Data), `"status":"idle"`) {
		}
	}
	return f, start, say
}

func status(t *testing.T, f apitest.Fixture, path string) *http.Response {
	t.Helper()
	res, err := f.Client.Get(f.URL + path)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res
}

func TestSharedChatShowsWhatItsMessagesShowAndNothingElse(t *testing.T) {
	t.Parallel()
	f, start, say := chatStudio(t)
	guest := f.Guest()
	ids := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "A private jetty"}, {Kind: "image", Prompt: "An attached fern"}})
	private, attached := ids[0], ids[1]
	notes := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/files?name=payslip.txt", "Tide at six.", nil, 201)).ID

	other := start("Another Chat")
	say(other, `{"content":"fixture:reply Somewhere else"}`)
	id := start("Garden <Plans>")
	jobs := func() []jobs.Job {
		return apitest.ReadJSON[struct{ Items []jobs.Job }](t, apitest.Request(t, f, "GET", "/api/jobs", "", nil, 200)).Items
	}
	say(id, `{"content":"fixture:tool generate {\"prompt\":\"a gum tree\",\"models\":[\"fixture-image\"]}"}`)
	made := finished(t, jobs)
	say(id, `{"content":"fixture:tool search {\"query\":\"jetty\"}"}`)
	say(id, fmt.Sprintf(`{"content":"fixture:reply Planted **wattles** ![fern](/api/media/%d/file).","images":[%d]}`, private, attached))
	say(id, `{"content":"fixture:tool ask {\"question\":\"Which bed first?\",\"choices\":[\"Front\",\"Back\"]}"}`)
	say(id, fmt.Sprintf(`{"content":"Read this","files":[%d]}`, notes))
	say(id, `{"content":"fixture:reply Early draft"}`)
	thread := apitest.ReadJSON[struct {
		Messages []struct {
			ID   int64
			Role string
		}
	}](t, apitest.Request(t, f, "GET", "/api/plugins/chat/conversations/"+id, "", nil, 200)).Messages
	say(id, fmt.Sprintf(`edit:%d:{"content":"fixture:reply Final answer"}`, thread[len(thread)-2].ID))

	if list := apitest.ReadJSON[[]chatLink](t, apitest.Request(t, f, "GET", "/api/plugins/shares/chats", "", nil, 200)); len(list) != 0 {
		t.Fatalf("a chat is public before Share: %+v", list)
	}
	link := apitest.ReadJSON[chatLink](t, apitest.Request(t, f, "POST", "/api/plugins/shares/chats/"+id, "", nil, 201))
	page := strings.TrimPrefix(link.URL, f.URL)
	api := strings.Replace(page, "/share/", "/api/shares/", 1)
	response := apitest.Request(t, guest, "GET", api+"/chat", "", nil, 200)
	raw, _ := io.ReadAll(response.Body)
	response.Body.Close()
	var shown sharedChat
	if err := json.Unmarshal(raw, &shown); err != nil {
		t.Fatal(err)
	}
	texts, media := []string{}, []int64{}
	for _, m := range shown.Messages {
		texts = append(texts, m.Text)
		for _, item := range m.Media {
			media = append(media, item.ID)
		}
	}
	if shown.Title != "Garden <Plans>" || !slices.Contains(texts, "Planted **wattles** fern.") || !slices.Contains(texts, "Final answer") || !slices.Contains(texts, "Which bed first?") {
		t.Fatalf("the page misses the chat's messages: %s", raw)
	}
	if want := []int64{made, attached}; !slices.Equal(media, want) {
		t.Fatalf("the page shows items %v, want the made and attached ones %v", media, want)
	}
	for _, hidden := range []string{"payslip", "Standing instruction", "Early draft", "Somewhere else", "Another Chat", "call_fixture", "fixture-chat",
		"private jetty", "attached fern", "account", "stats", "tool_calls", "writers", "promptHistory", `"history"`} {
		if strings.Contains(string(raw), hidden) {
			t.Errorf("the page gives away %q: %s", hidden, raw)
		}
	}
	// Only the page's own items open, through the link alone, and nothing is indexed.
	for item, want := range map[int64]int{made: 200, attached: 200, private: 404} {
		for _, part := range []string{"file", "thumb"} {
			res := status(t, guest, fmt.Sprintf("%s/%s/%d", api, part, item))
			if res.StatusCode != want || !strings.Contains(res.Header.Get("X-Robots-Tag"), "noindex") {
				t.Errorf("%s of item %d: status %d, robots %q", part, item, res.StatusCode, res.Header.Get("X-Robots-Tag"))
			}
		}
	}
	if res := status(t, guest, page); res.StatusCode == 404 || !strings.Contains(res.Header.Get("X-Robots-Tag"), "noindex") {
		t.Errorf("the page answers %d, robots %q", res.StatusCode, res.Header.Get("X-Robots-Tag"))
	}

	// An item deleted from the gallery leaves the page.
	apitest.Request(t, f, "DELETE", fmt.Sprintf("/api/media/%d", attached), "", nil, 204).Body.Close()
	if res := status(t, guest, fmt.Sprintf("%s/file/%d", api, attached)); res.StatusCode != 404 {
		t.Errorf("a deleted item still opens: %d", res.StatusCode)
	}
}

// finished waits for the only job to make its item.
func finished(t *testing.T, jobs func() []jobs.Job) int64 {
	t.Helper()
	for t.Context().Err() == nil {
		if list := jobs(); len(list) > 0 && len(list[0].Results) > 0 {
			return list[0].Results[0].ID
		}
	}
	t.Fatal("the job made nothing")
	return 0
}

func TestSharedChatIsASnapshotUntilUpdatedAndGoesWithItsLinkChatAndAccount(t *testing.T) {
	t.Parallel()
	f, start, say := chatStudio(t)
	guest := f.Guest()
	id := start("Snapshot")
	path := "/api/plugins/shares/chats/" + id
	apitest.Request(t, f, "POST", path, "", nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/plugins/shares/chats/unknown", "", nil, 404).Body.Close()
	say(id, `{"content":"fixture:reply First"}`)
	share := func() (chatLink, string) {
		link := apitest.ReadJSON[chatLink](t, apitest.Request(t, f, "POST", path, "", nil, 201))
		return link, strings.Replace(strings.TrimPrefix(link.URL, f.URL), "/share/", "/api/shares/", 1) + "/chat"
	}
	replies := func(api string) (out []string) {
		for _, m := range apitest.ReadJSON[sharedChat](t, apitest.Request(t, guest, "GET", api, "", nil, 200)).Messages {
			if m.Role == "assistant" {
				out = append(out, m.Text)
			}
		}
		return out
	}
	read := func(page string) string {
		response := apitest.Request(t, guest, "GET", page, "", nil, 404)
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		return response.Header.Get("Content-Type") + string(body)
	}
	gone := func(api, why string) {
		t.Helper()
		page := strings.TrimSuffix(strings.Replace(api, "/api/shares/", "/share/", 1), "/chat")
		if a, p := status(t, guest, api).StatusCode, status(t, guest, page).StatusCode; a != 404 || p != 404 {
			t.Errorf("%s: the chat answers %d and its page %d, want 404", why, a, p)
		}
		if got, unknown := read(page), read("/share/unknown"); got != unknown || !strings.Contains(got, "This Link No Longer Works") {
			t.Errorf("%s: the page reads %q, an unknown link's %q", why, got, unknown)
		}
	}

	link, api := share()
	say(id, `{"content":"fixture:reply Second"}`)
	apitest.Request(t, f, "PUT", "/api/plugins/chat/conversations/"+id, `{"title":"Renamed"}`, nil, 200).Body.Close()
	if got := replies(api); !slices.Equal(got, []string{"First"}) {
		t.Fatalf("a later reply joined the page by itself: %v", got)
	}
	updated, _ := share()
	if got := replies(api); updated.URL != link.URL || updated.Title != "Renamed" || !slices.Equal(got, []string{"First", "Second"}) {
		t.Fatalf("Update Link should keep the link and add the reply: %+v %v", updated, got)
	}
	if list := apitest.ReadJSON[[]chatLink](t, apitest.Request(t, f, "GET", "/api/plugins/shares/chats", "", nil, 200)); len(list) != 1 || list[0] != updated {
		t.Fatalf("the list should repeat the link: %+v", list)
	}
	// A message deleted from the chat leaves the page.
	thread := apitest.ReadJSON[struct{ Messages []struct{ ID int64 } }](t, apitest.Request(t, f, "GET", "/api/plugins/chat/conversations/"+id, "", nil, 200)).Messages
	apitest.Request(t, f, "DELETE", fmt.Sprintf("/api/plugins/chat/conversations/%s/messages/%d", id, thread[2].ID), "", nil, 204).Body.Close()
	if got := replies(api); !slices.Equal(got, []string{"First"}) {
		t.Fatalf("a deleted message stays on the page: %v", got)
	}

	apitest.Exec(t, f, "UPDATE accounts SET disabled=1 WHERE id=1")
	gone(api, "a disabled account")
	apitest.Exec(t, f, "UPDATE accounts SET disabled=0 WHERE id=1")
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	gone(api, "a revoked link")
	apitest.Request(t, f, "DELETE", path, "", nil, 404).Body.Close()
	_, again := share()
	if again == api {
		t.Fatal("sharing again after Revoke Link reopened the old link")
	}
	gone(api, "a revoked link once the chat is shared again")
	apitest.Request(t, f, "DELETE", "/api/plugins/chat/conversations/"+id, "", nil, 204).Body.Close()
	gone(again, "a deleted chat")
	if list := apitest.ReadJSON[[]chatLink](t, apitest.Request(t, f, "GET", "/api/plugins/shares/chats", "", nil, 200)); len(list) != 0 {
		t.Fatalf("a deleted chat is still listed: %+v", list)
	}
}

func TestSharedChatServesTheItemsItHadWhenSharedAndNothingOnceTheyGo(t *testing.T) {
	t.Parallel()
	f, start, say := chatStudio(t)
	guest := f.Guest()
	jobs := func() []jobs.Job {
		return apitest.ReadJSON[struct{ Items []jobs.Job }](t, apitest.Request(t, f, "GET", "/api/jobs", "", nil, 200)).Items
	}
	id := start("Later Pictures")
	say(id, `{"content":"fixture:tool generate {\"prompt\":\"a gum tree\",\"models\":[\"fixture-image\"]}"}`)
	made, job := finished(t, jobs), jobs()[0].ID
	path := "/api/plugins/shares/chats/" + id
	link := apitest.ReadJSON[chatLink](t, apitest.Request(t, f, "POST", path, "", nil, 201))
	page := strings.TrimPrefix(link.URL, f.URL)
	api := strings.Replace(page, "/share/", "/api/shares/", 1)
	answers := func(item int64, want int) {
		t.Helper()
		for _, part := range []string{"file", "thumb"} {
			if got := status(t, guest, fmt.Sprintf("%s/%s/%d", api, part, item)).StatusCode; got != want {
				t.Errorf("%s of item %d answers %d, want %d", part, item, got, want)
			}
		}
	}
	shown := func() (out []int64) {
		for _, m := range apitest.ReadJSON[sharedChat](t, apitest.Request(t, guest, "GET", api+"/chat", "", nil, 200)).Messages {
			for _, item := range m.Media {
				out = append(out, item.ID)
			}
		}
		return out
	}

	// The job makes another item after the chat is shared.
	later := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image"}})[0]
	apitest.Exec(t, f, "UPDATE media SET job_id=? WHERE id=?", job, later)
	if got := shown(); !slices.Equal(got, []int64{made}) {
		t.Errorf("the page shows %v, want only %d", got, made)
	}
	answers(made, 200)
	answers(later, 404)
	apitest.Request(t, f, "POST", path, "", nil, 201).Body.Close()
	if got := shown(); !slices.Equal(got, []int64{made, later}) {
		t.Errorf("Update Link shows %v, want %v", got, []int64{made, later})
	}
	answers(later, 200)
	apitest.Exec(t, f, "UPDATE media SET hidden=1 WHERE id=?", later)
	answers(later, 404)

	// With no text, deleting its last picture leaves nothing to show.
	apitest.Exec(t, f, "UPDATE chat_messages SET content='' WHERE role<>'tool'")
	if got := status(t, guest, page).StatusCode; got == 404 {
		t.Errorf("a chat with only a picture answers %d", got)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("/api/media/%d", made), "", nil, 204).Body.Close()
	for _, address := range []string{page, api + "/chat"} {
		if got := status(t, guest, address).StatusCode; got != 404 {
			t.Errorf("a chat with nothing left answers %d", got)
		}
	}
	apitest.Request(t, f, "POST", path, "", nil, 400).Body.Close()
}

func TestSharedChatForgetsALinkSignedWithAnotherKeyAndADeletedChat(t *testing.T) {
	t.Parallel()
	f, start, say := chatStudio(t)
	id := start("Old Key")
	say(id, `{"content":"fixture:reply First"}`)
	path := "/api/plugins/shares/chats/" + id
	apitest.Request(t, f, "POST", path, "", nil, 201).Body.Close()
	apitest.Exec(t, f, "UPDATE shares_chats SET token_hash=?", accounts.TokenHash("old-token"))
	if list := apitest.ReadJSON[[]chatLink](t, apitest.Request(t, f, "GET", "/api/plugins/shares/chats", "", nil, 200)); len(list) != 1 || list[0].URL != "" {
		t.Errorf("the list shows an address that doesn't open: %+v", list)
	}
	if link := apitest.ReadJSON[chatLink](t, apitest.Request(t, f, "POST", path, "", nil, 201)); link.URL != "" {
		t.Errorf("Update Link shows an address that doesn't open: %+v", link)
	}
	apitest.Request(t, f.Guest(), "GET", "/api/shares/old-token/chat", "", nil, 200).Body.Close()

	apitest.Request(t, f, "DELETE", "/api/plugins/chat/conversations/"+id, "", nil, 204).Body.Close()
	for left := 1; left > 0 && !t.Failed(); time.Sleep(5 * time.Millisecond) {
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM shares_chats").Scan(&left)
		}); err != nil {
			t.Fatal(err)
		}
	}
}
