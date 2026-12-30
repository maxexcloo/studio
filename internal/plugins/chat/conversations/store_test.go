package conversations

import (
	"database/sql"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/files"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Searching chats matches a title or the text of a message or reply, ignoring case, but not tool
// output, and reads a LIKE wildcard as itself.
func TestListSearchesTitlesAndMessages(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := chattest.NewStore(t)
	var account int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&account); err != nil {
			return err
		}
		for i, c := range []struct {
			id, title string
			messages  []radiance.ChatMessage
		}{
			{"empty", "Fox Sketches", nil},
			{"title", "Fox Portraits", []radiance.ChatMessage{{Role: "user", Content: "Hello"}}},
			{"asked", "Plans", []radiance.ChatMessage{{Role: "user", Content: "Make a FOX in snow"}}},
			{"replied", "Ideas", []radiance.ChatMessage{{Role: "user", Content: "Ideas?"}, {Role: "assistant", Content: "A red fox at dusk, 100% sharp."}}},
			{"tool", "Search", []radiance.ChatMessage{{Role: "tool", Content: `{"title":"fox"}`}}},
		} {
			conversation := wire.Conversation{ID: c.id, Turn: "t"}
			if _, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
				VALUES (?,?,?,'m','idle','','t',?)`, c.id, account, c.title, i); err != nil {
				return err
			}
			for _, m := range c.messages {
				if _, err := AppendMessages(ctx, tx, conversation, wire.Message{ChatMessage: m}); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := newService(assistant.New(plugin.Services{Store: db}))
	found := func(query string) []string {
		list, _, err := s.page(ctx, account, false, listing{Query: query}, "", 10)
		if err != nil {
			t.Fatal(err)
		}
		var ids []string
		for _, c := range list {
			ids = append(ids, c.ID)
		}
		return ids
	}
	if got := found("fox"); !slices.Equal(got, []string{"replied", "asked", "title"}) {
		t.Errorf("fox found %v", got)
	}
	if got := found("100%"); !slices.Equal(got, []string{"replied"}) {
		t.Errorf("100%% found %v", got)
	}
	if got := found("0%s"); len(got) != 0 {
		t.Errorf("0%%s found %v", got)
	}
	if got := found(""); len(got) != 4 {
		t.Errorf("no query found %v", got)
	}
	// A row shows its newest text, and a chat with no messages isn't listed.
	list, _, err := s.page(ctx, account, false, listing{}, "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if list[1].ID != "replied" || list[1].Preview != "A red fox at dusk, 100% sharp." {
		t.Errorf("replied lists as %+v", list[1])
	} // Each sort pages one at a time through its cursor in its own order.
	for sort, want := range map[string][]string{
		"":              {"tool", "replied", "asked", "title"},
		"activeReverse": {"title", "asked", "replied", "tool"},
		"oldest":        {"title", "asked", "replied", "tool"},
		"name":          {"title", "replied", "asked", "tool"},
		"nameReverse":   {"tool", "asked", "replied", "title"},
	} {
		var got []string
		for after := "start"; after != ""; {
			page, next, err := s.page(ctx, account, false, listing{Sort: sort}, strings.TrimPrefix(after, "start"), 1)
			if err != nil {
				t.Fatal(err)
			}
			for _, c := range page {
				got = append(got, c.ID)
			}
			after = next
		}
		if !slices.Equal(got, want) {
			t.Errorf("sort %q lists %v, want %v", sort, got, want)
		}
	}
}

// The thread gets a tool result's jobs as their IDs and statuses and, from a result without jobs,
// the items it found as their IDs and kinds, without the note to the model.
func TestShownKeepsWhatTheThreadReads(t *testing.T) {
	t.Parallel()
	got := shown("generate", `{"jobs":[{"id":12345678,"kind":"image","model":"m","status":"queued","prompt":"a long prompt"}],"note":"Queued, not made yet.","gallery":"/images"}`)
	if got != `{"gallery":"/images","jobs":[{"id":12345678,"status":"queued"}]}` {
		t.Fatal(got)
	}
	got = shown("more_like_this", `[{"id":1,"status":"done","prompt":"p"},{"id":2,"status":"queued"}]`)
	if got != `[{"id":1,"status":"done"},{"id":2,"status":"queued"}]` {
		t.Fatal(got)
	}
	got = shown("search", `{"items":[{"file":"/f","media":{"id":3,"kind":"image","prompt":"a long prompt"}}],"nextCursor":"c"}`)
	if got != `{"items":[{"file":"/f","media":{"id":3,"kind":"image"}}],"nextCursor":"c"}` {
		t.Fatal(got)
	}
	// Activity's card lists the jobs themselves.
	got = shown("queue", `{"jobs":[{"id":4,"kind":"image","model":"m","origin":"chat","prompt":"p","status":"done"}],"waiting":[]}`)
	if got != `{"jobs":[{"id":4,"kind":"image","model":"m","prompt":"p","status":"done"}],"waiting":[]}` {
		t.Fatal(got)
	}
	// Records with an ID and a status that aren't the call's jobs keep what their cards show.
	for _, kept := range []string{
		`{"comparisons":[{"id":5,"prompt":"p","status":"done","title":"Fog","variants":[{"jobId":6,"model":"m","status":"done"}]}]}`,
		`{"cards":[{"id":7,"jobs":[{"id":8,"modelName":"Flux 2","status":"done"}],"kind":"image","prompt":"p","status":"ready"}]}`,
		`{"proposals":[{"id":9,"kind":"project","status":"open","title":"Harbours","why":"Liked often"}]}`,
	} {
		if got := shown("dream", kept); got != kept {
			t.Errorf("cut %s to %s", kept, got)
		}
	}
	got = shown("comparisons", `{"id":5,"status":"done","variants":[{"media":[{"id":3,"kind":"image","mime":"image/png","prompt":"a long prompt"}]}]}`)
	if got != `{"id":5,"status":"done","variants":[{"media":[{"id":3,"kind":"image"}]}]}` {
		t.Fatal(got)
	}
}

func newService(a *assistant.Service) *Service { return New(a, files.New(a)) }
