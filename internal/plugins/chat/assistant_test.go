package chat

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// replying is a chat service whose writer gives each reply in turn, and the messages it was asked with.
func replying(t *testing.T, replies ...string) (*service, store.Account, *[][]radiance.ChatMessage) {
	asked := &[][]radiance.ChatMessage{}
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		*asked = append(*asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(*asked)-1]}, nil
	}, func(string, any) {})
	return s, a, asked
}

func TestItemOriginContextReadsSourceChatAndSetTitle(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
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
	s.Core = domains.New(domains.Offers{Chats: offered{s}})
	got := s.ItemContext(ctx, a.ID, store.Media{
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
	s, a, _ := replying(t)
	ctx := t.Context()
	var made, edited store.Media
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
	for _, item := range []store.Media{made, edited} {
		item.Origin, item.OriginRef = "chat", "c"
		got := strings.Join(s.chatOrigin(ctx, a.ID, item, item), "\n")
		want := "Source chat: Talk\nUser request in chat: Harbours at dawn\nUser request in chat: Add a red boat\nAssistant context in chat: Queued the red boat.\n" +
			plugin.ChatFollowed + "Now a desert"
		if got != want {
			t.Errorf("the picture's context = %q, want %q", got, want)
		}
	}
}

func TestTitlesAreWrittenInAustralianEnglishOnly(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	var titleSystem string
	s.Assistant = &radiance.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
		titleSystem = messages[0].Content
		return `{"title":"Harbour Sunset"}`, nil
	}}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: "c", Turn: "t"}, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Harbour sunset"}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s.title(t.Context(), a, wire.Conversation{ID: "c", Model: "cloud/talker"}, "Queued it.")
	if strings.Contains(titleSystem, prompts.AmericanEnglish) {
		t.Fatalf("title system prompt contradicted Australian English with American English: %s", titleSystem)
	}
}
