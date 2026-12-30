package origin

import (
	"database/sql"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest/story"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// testOrigin is a service whose one conversation, "c", has said nothing.
func testOrigin(t *testing.T) (*Service, accounts.Account) {
	shared, a := chattest.New(t, nil, func(string, any) {})
	f := files.New(shared)
	return New(shared, conversations.New(shared, f), f), a
}

// told tells the story in "c", which an item's context then reads, and returns the picture it made.
func told(t *testing.T, s *Service, a accounts.Account) items.Media {
	t.Helper()
	item := story.Fill(t, s.Store, a)
	s.Core = domains.New(domains.Offers{Chats: s})
	return item
}

func TestItemOriginContextReadsSourceChatAndSetTitle(t *testing.T) {
	t.Parallel()
	s, a := testOrigin(t)
	ctx := t.Context()
	conv := wire.Conversation{ID: "conv-1", Turn: "t1"}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,instructions,updated_at)
			VALUES (?,?,?,'cloud/talker','idle','','t1',?,1)`, conv.ID, a.ID, "Culture Shock Series", "Candid slice-of-life film feel."); err != nil {
			return err
		}
		for _, m := range []radiance.ChatMessage{
			{Role: "user", Content: "Start a series of candid slice-of-life scenes in Tokyo"},
			{Role: "assistant", Content: "Setting up natural candid hotel and street scenes."},
			{Role: "user", Content: "Round 2 in a neon arcade"},
			{Role: "user", Content: "Round 3 in a busy Tokyo hotel lobby"},
		} {
			if _, err := conversations.AppendMessages(ctx, tx, conv, wire.Message{ChatMessage: m}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	s.Core = domains.New(domains.Offers{Chats: s})
	got := s.ItemContext(ctx, a.ID, items.Media{
		ID:        99,
		Origin:    "chat",
		OriginRef: conv.ID,
		SetTitle:  "Round 3 Hotel Lobby",
	})
	for _, want := range []string{
		"Round 3 Hotel Lobby",
		"Culture Shock Series",
		"Candid slice-of-life film feel.",
		"User request in chat: Start a series of candid slice-of-life scenes in Tokyo",
		"Round 3 in a busy Tokyo hotel lobby",
		"Setting up natural candid hotel and street scenes.",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("the item's context is missing %q:\n%s", want, got)
		}
	}
}

// A picture brings the requests that led to it and the reply that made it, not the chat's latest.
func TestChatOriginReadsTheTurnsThatMadeAPicture(t *testing.T) {
	t.Parallel()
	s, a := testOrigin(t)
	ctx := t.Context()
	var made, edited items.Media
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var asked, retried int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','m','{}','failed',0,0) RETURNING id`, a.ID).Scan(&asked); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,retry_of)
			VALUES (?,'image','m','{}','done',0,0,?) RETURNING id`, a.ID, asked).Scan(&retried); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id)
			VALUES (?,'image','x',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, retried).Scan(&made.ID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id)
			VALUES (?,'image','y',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, made.ID).Scan(&edited.ID); err != nil {
			return err
		}
		for _, turn := range []struct {
			id       string
			messages []radiance.ChatMessage
		}{
			{"t1", []radiance.ChatMessage{{Role: "user", Content: "Harbours at dawn"}, {Role: "assistant", Content: "Harbours it is."}}},
			{"t2", []radiance.ChatMessage{{Role: "user", Content: "Add a red boat"}, {Role: "assistant"},
				{Role: "tool", Content: fmt.Sprintf(`{"jobs":[{"id":%d,"status":"queued"}]}`, asked)}, {Role: "assistant", Content: "Queued the red boat."}}},
			{"t3", []radiance.ChatMessage{{Role: "user", Content: "Now a desert"}, {Role: "assistant", Content: "Queued a desert."}}},
		} {
			for _, m := range turn.messages {
				if _, err := conversations.AppendMessages(ctx, tx, wire.Conversation{ID: "c", Turn: turn.id}, wire.Message{ChatMessage: m}); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, item := range []items.Media{made, edited} {
		item.Origin, item.OriginRef = "chat", "c"
		got := strings.Join(s.Origin(ctx, a.ID, item, item), "\n")
		want := "Source chat: Talk\nUser request in chat: Harbours at dawn\nUser request in chat: Add a red boat\nAssistant context in chat: Queued the red boat.\n" +
			plugin.ChatFollowed + "Now a desert"
		if got != want {
			t.Errorf("the picture's context = %q, want %q", got, want)
		}
	}
}

// Writers of what an item becomes read this context (internal/assistant).
func TestItemContextHoldsTheChatThatMadeIt(t *testing.T) {
	t.Parallel()
	s, a := testOrigin(t)
	got := s.ItemContext(t.Context(), a.ID, told(t, s, a))
	for _, want := range story.Parts {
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
	s, a := testOrigin(t)
	item := told(t, s, a)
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
	s, a := testOrigin(t)
	recent := func(account, since int64, limit int) (ids []string) {
		t.Helper()
		if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
			chats, err := s.RecentConversations(t.Context(), tx, account, since, limit)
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
	s, a := testOrigin(t)
	item := told(t, s, a)
	parent := item.ID
	for range 6 {
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id)
				VALUES (?,'image','z',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, parent).Scan(&parent)
		}); err != nil {
			t.Fatal(err)
		}
	}
	last, err := s.Store.Items.Media(t.Context(), a.ID, parent)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.ItemContext(t.Context(), a.ID, last); !strings.Contains(got, story.Long) {
		t.Errorf("a picture made from another lost its first one's chat:\n%s", got)
	}
	// An item shared with another account keeps its origin, but not what that chat says.
	if got := s.ItemContext(t.Context(), a.ID+1, item); got != "" {
		t.Errorf("another account's chat was read:\n%s", got)
	}
}

func TestLongChatsDropTheOldestRequestsWhole(t *testing.T) {
	t.Parallel()
	s, a := testOrigin(t)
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
		parts, err := s.Direction(t.Context(), a.ID, "c", 0, 0)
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
