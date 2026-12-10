package chat

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

// Messages saved with their text inside the JSON value keep it in the content column, and read back
// as before.
func TestMessageContentMovesToItsColumn(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	migrations, _ := fs.Sub(embedded, "migrations")
	names, _ := fs.Glob(migrations, "*.sql")
	before := fstest.MapFS{}
	for _, name := range names {
		if name < "008" {
			body, _ := fs.ReadFile(migrations, name)
			before[name] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "chat", before); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
			VALUES ('c',?,'Foxes','m','idle','','t',1);
			INSERT INTO chat_messages(conversation_id,turn,role,value) VALUES
			('c','t','user','{"role":"user","content":"Make a fox","images":[7]}'),
			('c','t','assistant','{"role":"assistant","tool_calls":[{"id":"x","type":"function","function":{"name":"generate","arguments":"{}"}}]}'),
			('c','t','tool','{"role":"tool","content":"{\"jobs\":[]}","tool_call_id":"x"}')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "chat", migrations); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM chat_messages WHERE value->'$.content' IS NOT NULL").Scan(&left)
	}); err != nil || left != 0 {
		t.Fatalf("messages still holding content in JSON = %d, %v", left, err)
	}
	messages, err := (&service{Store: db}).records(ctx, a.ID, "c", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 3 || messages[0].Content != "Make a fox" || len(messages[0].Images) != 1 ||
		messages[1].Content != "" || len(messages[1].Calls) != 1 || messages[2].Content != `{"jobs":[]}` || messages[2].ToolCallID != "x" {
		t.Fatalf("messages = %+v", messages)
	}
}
