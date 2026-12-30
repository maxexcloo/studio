package conversations

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/migrations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A chat saved before versions reads back as it was, as one branch.
func TestVersionsKeepFlatChats(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	source := migrations.Files
	if err := db.MigratePlugin(ctx, "chat", testsqlite.MigrationsBefore(t, source, "012")); err != nil {
		t.Fatal(err)
	}
	var account int64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&account); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('c',?,'C','m','idle','','t',0);
			INSERT INTO chat_messages(conversation_id,turn,role,content,value,queue) VALUES
				('c','t','user','one','{}',''),('c','t','assistant','','{"tool_calls":[{"id":"x","type":"function","function":{"name":"search","arguments":"{}"}}]}',''),
				('c','t','tool','{}','{"tool_call_id":"x"}',''),('c','t','assistant','A.','{}',''),
				('c','u','user','two','{}',''),('c','u','assistant','B.','{}',''),('c','v','user','queued','{}','next')`, account)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// Before versions a thread read every message in order.
	var before []wire.Message
	err = db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+messageFields+" FROM chat_messages WHERE conversation_id='c' ORDER BY id")
		if err == nil {
			before, err = database.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return scanMessage(rows) })
		}
		return err
	})
	if err != nil || len(before) != 7 {
		t.Fatalf("before: %d messages, %v", len(before), err)
	}
	if err := db.MigratePlugin(ctx, "chat", source); err != nil {
		t.Fatal(err)
	}
	s := newService(assistant.New(plugin.Services{Store: db}))
	after, err := s.Records(ctx, account, "c", 0, false)
	if err != nil || !reflect.DeepEqual(after, before) {
		t.Fatalf("after versions:\n%+v\nwant\n%+v (%v)", after, before, err)
	}
	history, err := s.Records(ctx, account, "c", 0, true)
	if err != nil || len(history) != 6 {
		t.Fatalf("history: %d messages, %v", len(history), err)
	}
}
