package conversations

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Next messages saved before a word was marked Never aren't offered with it, in the list, the open chat or an
// event, unless the person has used the word in that chat themselves.
func TestSavedNextMessagesKeepToNever(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := chattest.NewStore(t)
	a := accounts.Account{}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID); err != nil {
			return err
		}
		for id, asked := range map[string]string{"plain": "Draw a sailor", "hatted": "Draw a sailor in a hat"} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,next)
				VALUES (?,?,'Sailors','m','idle','','t',1,'["Add a wide hat","Make it dusk"]')`, id, a.ID); err != nil {
				return err
			}
			if _, err := AppendMessages(ctx, tx, wire.Conversation{ID: id, Turn: "t"}, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: asked}}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	published := ""
	service := func(refs ...taste.Ref) *Service {
		return New(assistant.New(plugin.Services{Store: db, Context: ctx, Enabled: func(id string) bool { return id == "taste" },
			Core: domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: refs}}}}),
			Publish: func(_ int64, _ string, payload any) error {
				published = strings.Join(payload.(wire.Conversation).Next, ", ")
				return nil
			}}))
	}
	const both, dusk = "Add a wide hat, Make it dusk", "Make it dusk"
	for _, c := range []struct {
		s             *Service
		plain, hatted string
	}{
		{service(), both, both},
		{service(taste.Ref{Kind: "words", ID: "hats", Never: true}), dusk, both},
	} {
		page, err := c.s.List(ctx, a, wire.ConversationQuery{})
		if err != nil || len(page.Items) != 2 {
			t.Fatalf("listed %+v: %v", page.Items, err)
		}
		for _, listed := range page.Items {
			want := map[string]string{"plain": c.plain, "hatted": c.hatted}[listed.ID]
			thread, err := c.s.Open(ctx, a, wire.ThreadQuery{ConversationPath: wire.ConversationPath{ID: listed.ID}})
			if err != nil {
				t.Fatal(err)
			}
			kept, err := c.s.Lookup(ctx, a.ID, listed.ID)
			if err != nil {
				t.Fatal(err)
			}
			c.s.Changed(a.ID, kept)
			for from, got := range map[string]string{"the list": strings.Join(listed.Next, ", "), "the chat": strings.Join(thread.Conversation.Next, ", "), "an event": published} {
				if got != want {
					t.Errorf("%s: %s offers %q, want %q", listed.ID, from, got, want)
				}
			}
		}
	}
}
