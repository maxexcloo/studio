// Package story fills a chat for the tests of what reads one.
package story

import (
	"database/sql"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Long is past what context once kept of each request.
var Long = "A picture book about a lighthouse keeper's winter. " + strings.Repeat("Every page is hand painted in gouache with soft edges. ", 8) + "The last page is always at dawn."

// Fill fills the chat "c" with a long brief, a character and a change of mind, and returns the
// picture its second request made. The person asks for a harbour after it.
func Fill(t *testing.T, db *store.Store, a accounts.Account) items.Media {
	t.Helper()
	ctx := t.Context()
	var made int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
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
			{{Role: "user", Content: Long}, {Role: "assistant", Content: "A lovely idea."}},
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
	item, err := db.Items.Media(ctx, a.ID, made)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

// Parts are what a reader of the story should be given.
var Parts = []string{Long, "Never show snowmen.", "a tall keeper with a grey braid", "no scarf, give Maren a lantern", "Maren in a red scarf"}
