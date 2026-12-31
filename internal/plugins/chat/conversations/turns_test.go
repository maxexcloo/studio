package conversations

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// answered is a chat, "c" of account 1, that ends with a question and its reply.
func answered(t *testing.T) (*Service, *store.Store) {
	t.Helper()
	db := chattest.NewStore(t)
	exec := chattest.Exec(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,head) VALUES ('c',1,'C','m','idle','','t',1,2)`)
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,queue,parent) VALUES
		(1,'c','t','user','Hello','{}','',0),(2,'c','t','assistant','Hi','{}','',1)`)
	return newService(assistant.New(plugin.Services{Store: db, DataDir: t.TempDir(), Publish: func(int64, string, any) error { return nil }})), db
}

// A reply that starts just after a removal has read its chat keeps the thread it answers.
func TestRemovingRefusesAReplyThatJustStarted(t *testing.T) {
	t.Parallel()
	s, db := answered(t)
	testsqlite.AfterFirstRow(t, db, "FROM chat_conversations WHERE account_id=? AND id=?", func() error {
		return db.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.Exec("UPDATE chat_conversations SET status='running' WHERE id='c'")
			return err
		})
	})
	_, err := s.Remove(t.Context(), accounts.Account{ID: 1}, wire.MessagePath{ConversationPath: wire.ConversationPath{ID: "c"}, MessageID: 1})
	if left := chattest.ReadString(t, db, "SELECT count(*) FROM chat_messages"); !errors.Is(err, ErrRunning) || left != "2" {
		t.Errorf("removing left %s messages: %v", left, err)
	}
}

// A turn that can't start again is failed though Studio is stopping, so its chat offers Retry.
func TestACutTurnFailsWhileStudioStops(t *testing.T) {
	t.Parallel()
	s, db := answered(t)
	ctx, stop := context.WithCancel(t.Context())
	stop()
	s.FailCut(ctx, cutTurn{1, "c"})
	if status := chattest.ReadString(t, db, "SELECT status FROM chat_conversations"); status != "failed" {
		t.Errorf("the cut turn is %s", status)
	}
}

// A search shows the words around what it found, though letters before it take more or fewer bytes in
// lower case.
func TestAMatchedLineShowsWhatWasFound(t *testing.T) {
	t.Parallel()
	for name, letter := range map[string]string{"plain": "a", "longer": "Ⱥ", "shorter": "İ"} {
		text := strings.Repeat(letter, 200) + " The Red Fox sleeps"
		if got, want := matchedLine("A hen\n"+text, "FOX"), "…"+strings.Repeat(letter, 51)+" The Red Fox sleeps"; got != want {
			t.Errorf("%s: found %q, want %q", name, got, want)
		}
	}
}
