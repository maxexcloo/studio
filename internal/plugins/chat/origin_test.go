package chat

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// longBrief is past what context once kept of each request.
var longBrief = "A picture book about a lighthouse keeper's winter. " + strings.Repeat("Every page is hand painted in gouache with soft edges. ", 8) + "The last page is always at dawn."

// storied fills the chat "c" with a long brief, a character and a change of mind, and returns the
// picture its second request made. The person asks for a harbour after it.
func storied(t *testing.T, s *service, a store.Account) store.Media {
	t.Helper()
	ctx := t.Context()
	var made int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET instructions=? WHERE id='c'`, strings.Repeat("Keep to a winter palette. ", 20)+"Never show snowmen."); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO characters(id,account_id,name,appearance) VALUES (1,?,'Maren','a tall keeper with a grey braid and a yellow oilskin coat')`, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO chat_characters(conversation_id,character_id) VALUES ('c',1)`); err != nil {
			return err
		}
		var job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','m','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,origin,origin_ref)
			VALUES (?,'image','x',1,1,0,'image/png','Maren trims the lamp','m',0,?,'chat','c') RETURNING id`, a.ID, job).Scan(&made); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,origin_ref,verdict)
			VALUES (?,'image','y',1,1,0,'image/png','Maren in a red scarf','m',0,'chat','c','hide')`, a.ID); err != nil {
			return err
		}
		for _, turn := range [][]radiance.ChatMessage{
			{{Role: "user", Content: longBrief}, {Role: "assistant", Content: "A lovely idea."}},
			{{Role: "user", Content: "Actually no scarf, give Maren a lantern"}, {Role: "assistant"},
				{Role: "tool", Content: fmt.Sprintf(`{"jobs":[{"id":%d,"status":"queued"}]}`, job)}, {Role: "assistant", Content: "Maren has her lantern."}},
			{{Role: "user", Content: "Next a harbour"}, {Role: "assistant", Content: "Queued a harbour."}},
		} {
			for _, m := range turn {
				if _, err := conversations.AppendMessages(ctx, tx, wire.Conversation{ID: "c", Turn: turn[0].Content}, wire.Message{ChatMessage: m}); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	s.Core = domains.New(domains.Offers{Chats: offered{s}})
	item, err := s.Store.Media(ctx, a.ID, made)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

var storiedParts = []string{longBrief, "Never show snowmen.", "a tall keeper with a grey braid", "no scarf, give Maren a lantern", "Maren in a red scarf"}

// Writers of what an item becomes read this context (internal/assistant).
func TestItemContextHoldsTheChatThatMadeIt(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	got := s.ItemContext(t.Context(), a.ID, storied(t, s, a))
	for _, want := range storiedParts {
		if !strings.Contains(got, want) {
			t.Errorf("the item's context is missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, plugin.ChatAsked+"Next a harbour") || !strings.Contains(got, plugin.ChatFollowed+"Next a harbour") {
		t.Errorf("what was said after the picture should be told apart from what made it:\n%s", got)
	}
	if !plugin.ChatLed(got) {
		t.Error("a chat with a direction should lead")
	}
}

// Writers read the first few messages after a result, each cut short, and none from a version of the
// chat no longer shown.
func TestWhatFollowsAResultIsBounded(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	item := storied(t, s, a)
	exec := func(query string, args ...any) {
		t.Helper()
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error { _, err := tx.ExecContext(t.Context(), query, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		for i := range 10 {
			if _, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: "c", Turn: fmt.Sprint("after ", i)},
				wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: fmt.Sprintf("Then %d. %s", i, strings.Repeat("word ", 300))}}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	followed := func() (lines []string) {
		for line := range strings.Lines(s.ItemContext(t.Context(), a.ID, item)) {
			if text, ok := strings.CutPrefix(line, plugin.ChatFollowed); ok {
				lines = append(lines, strings.TrimSpace(text))
			}
		}
		return lines
	}
	got := followed()
	if len(got) != followUps || got[0] != "Next a harbour" || !strings.HasPrefix(got[1], "Then 0.") {
		t.Fatalf("want the first %d messages after the picture, got %q", followUps, got)
	}
	for _, line := range got {
		if n := len([]rune(line)); n > followUpRunes+1 {
			t.Errorf("a message after the picture runs to %d characters", n)
		}
	}
	exec(`UPDATE chat_conversations SET head=(SELECT min(id) FROM chat_messages WHERE conversation_id='c') WHERE id='c'`)
	if got := followed(); len(got) != 0 {
		t.Errorf("another version of the chat followed the picture: %q", got)
	}
}

// Dream finds the account's latest chats that hold something the person said.
func TestRecentConversationsAreTheAccountsOwnWithMessages(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	recent := func(account, since int64, limit int) (ids []string) {
		t.Helper()
		if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
			chats, err := recentConversations(t.Context(), tx, account, since, limit)
			for _, c := range chats {
				ids = append(ids, c.ID)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return ids
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		var other int64
		if err := tx.QueryRowContext(t.Context(), "INSERT INTO accounts(subject,name) VALUES ('other','Other') RETURNING id").Scan(&other); err != nil {
			return err
		}
		for i, chat := range []struct {
			id, said string
			account  int64
		}{{"older", "A pier", a.ID}, {"newer", "A quay", a.ID}, {"empty", "", a.ID}, {"blank", " ", a.ID}, {"theirs", "A reef", other}, {"deleted", "A cove", a.ID}} {
			if _, err := tx.ExecContext(t.Context(), `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
				VALUES (?,?,?,'m','idle','','t',?)`, chat.id, chat.account, chat.id, 100+i); err != nil {
				return err
			}
			if chat.said == "" {
				continue
			}
			if _, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: chat.id, Turn: "t"}, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: chat.said}}); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(t.Context(), "DELETE FROM chat_conversations WHERE id='deleted'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		since int64
		limit int
		want  string
	}{{0, 10, "newer older"}, {0, 1, "newer"}, {101, 10, "newer"}} {
		if got := strings.Join(recent(a.ID, test.since, test.limit), " "); got != test.want {
			t.Errorf("since %d, up to %d: %q, want %q", test.since, test.limit, got, test.want)
		}
	}
}

func TestItemContextFollowsAnItemToItsFirst(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	item := storied(t, s, a)
	parent := item.ID
	for range 6 {
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id)
				VALUES (?,'image','z',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, parent).Scan(&parent)
		}); err != nil {
			t.Fatal(err)
		}
	}
	last, err := s.Store.Media(t.Context(), a.ID, parent)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.ItemContext(t.Context(), a.ID, last); !strings.Contains(got, longBrief) {
		t.Errorf("a picture made from another lost its first one's chat:\n%s", got)
	}
	// An item shared with another account keeps its origin, but not what that chat says.
	if got := s.ItemContext(t.Context(), a.ID+1, item); got != "" {
		t.Errorf("another account's chat was read:\n%s", got)
	}
}

func TestSuggestedMessagesKnowTheChat(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	storied(t, s, a)
	var given string
	s.Assistant = &radiance.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
		given = messages[len(messages)-1].Content
		return `{"next":["Make it stormy","Animate it"]}`, nil
	}}
	c, err := s.conversations.Lookup(t.Context(), a.ID, "c")
	if err != nil {
		t.Fatal(err)
	}
	s.offerNext(t.Context(), a, c, "Queued a harbour.")
	for _, want := range append([]string{"Next a harbour"}, storiedParts...) {
		if !strings.Contains(given, want) {
			t.Errorf("suggested messages weren't given %q:\n%s", want, given)
		}
	}
	// A turn that a later one has replaced asks for none.
	given, c.Turn = "", "earlier"
	if s.offerNext(t.Context(), a, c, "Queued a harbour."); given != "" {
		t.Errorf("a replaced turn asked for messages with %q", given)
	}
}

func TestLongChatsDropTheOldestRequestsWhole(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	var ids []int64
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		for i := range 30 {
			saved, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: "c", Turn: fmt.Sprint(i)},
				wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: fmt.Sprintf("Request %d. %s End %d.", i, strings.Repeat("word ", 80), i)}})
			if err != nil {
				return err
			}
			ids = append(ids, saved[0].ID)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	read := func() string {
		parts, err := s.chatContext(t.Context(), a.ID, "c", 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join(parts, "\n")
	}
	whole := func(got string, i int) bool {
		starts, ends := strings.Contains(got, fmt.Sprintf("Request %d. ", i)), strings.Contains(got, fmt.Sprintf(" End %d.", i))
		if starts != ends {
			t.Errorf("request %d was cut short", i)
		}
		return starts
	}
	got := read()
	if !whole(got, 0) || whole(got, 1) || !whole(got, 29) {
		t.Errorf("want the opening and latest requests without those after the opening:\n%s", got)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `UPDATE chat_conversations SET summary='They settled on gouache.',summary_to=? WHERE id='c'`, ids[25])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got = read(); !strings.Contains(got, "They settled on gouache.") || whole(got, 24) || !whole(got, 25) {
		t.Errorf("want the summary, then the requests it doesn't cover:\n%s", got)
	}
}

// offerLoRA connects s to a fake Radiance and gives its adapter a reviewed Library record.
func offerLoRA(t *testing.T, s *service) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "key")
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	if err := library.Import(t.Context(), s.Store, []library.Entry{
		{Kind: "loras", ID: radiancefake.Adapter, Name: "Soft Glow", Data: []byte(`{}`)},
	}); err != nil {
		t.Fatal(err)
	}
	// An imported record waits for review, and only reviewed LoRAs are suggested.
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE library_items SET reviewed_at=1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
