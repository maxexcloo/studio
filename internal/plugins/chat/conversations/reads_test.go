package conversations

import (
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/migrations"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// An upgrade brings across how far each chat still there was read, for its own account alone, and
// leaves the other preferences as they were.
func TestReadsMigrationBringsAcrossChatsStillThere(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	source := migrations.Files
	if err := db.MigratePlugin(ctx, "chat", testsqlite.MigrationsBefore(t, source, "174")); err != nil {
		t.Fatal(err)
	}
	exec := chattest.Exec(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator'),(2,'other','Other','user'),(3,'third','Third','user')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES
		('a',1,'A','m','idle','','',1),('b',1,'B','m','idle','','',1),('c',2,'C','m','idle','','',1)`)
	exec(`INSERT INTO account_preferences VALUES
		(1,'{"chatRead":{"a":{"at":5,"message":7},"b":{"at":6},"c":{"at":9,"message":9},"gone":{"at":1,"message":1}},"chatReadFrom":4}'),
		(2,'{"chatRead":{"c":{"at":8,"message":2}}}'),(3,'{"promptHistory":true}')`)
	if err := db.MigratePlugin(ctx, "chat", source); err != nil {
		t.Fatal(err)
	}
	all := func(want string) {
		t.Helper()
		if got := chattest.ReadString(t, db, `SELECT coalesce(group_concat(account_id||conversation_id||':'||at||':'||message_id,' ' ORDER BY account_id,conversation_id),'') FROM chat_reads`); got != want {
			t.Errorf("reads are %q, want %q", got, want)
		}
	}
	all("1a:5:7 1b:6:0 2c:8:2")
	if got := chattest.ReadString(t, db, `SELECT group_concat(value,' ' ORDER BY account_id) FROM account_preferences`); got != `{"chatReadFrom":4} {} {"promptHistory":true}` {
		t.Errorf("preferences are %s", got)
	}
	exec(`DELETE FROM chat_conversations WHERE id='a'`)
	all("1b:6:0 2c:8:2")
	exec(`DELETE FROM accounts WHERE id=2`)
	all("1b:6:0")
}
