package files

import (
	"database/sql"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/store/database"
)

// A file goes with the last message or chat that attaches it, and one never attached goes after a day.
func TestUnusedFilesAreCleared(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := chattest.NewStore(t)
	now, old := time.Now().UnixMilli(), time.Now().Add(-25*time.Hour).UnixMilli()
	exec := func(query string, args ...any) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, query, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('a',1,'A','m','idle','','t',0),('b',1,'B','m','idle','','t',0)`)
	// Files 1 and 2 are shared by two messages, 3 by one, 4 is new and 5 old, neither attached.
	exec(`INSERT INTO chat_files(id,account_id,name,mime,data,created_at) VALUES (1,1,'1','text/plain','x',?1),(2,1,'2','text/plain','x',?1),
		(3,1,'3','text/plain','x',?1),(4,1,'4','text/plain','x',?2),(5,1,'5','text/plain','x',?1)`, old, now)
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,content,value) VALUES
		(1,'a','t','user','','{"files":[{"id":1},{"id":2}]}'),(2,'b','t','user','','{"files":[{"id":1}]}'),(3,'b','t','user','','{"files":[{"id":3}]}')`)
	files := func() []int64 {
		t.Helper()
		var ids []int64
		err := db.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT id FROM chat_files ORDER BY id`)
			if err == nil {
				ids, err = database.Collect(rows, func(rows *sql.Rows) (int64, error) { var id int64; return id, rows.Scan(&id) })
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return ids
	}
	// A queued message that is sent leaves the queue as a new row, so its file stays.
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,queue) VALUES (4,'b','t','user','','{"files":[{"id":4}]}','next')`)
	exec(`DELETE FROM chat_messages WHERE id=4`)
	exec(`DELETE FROM chat_messages WHERE id=3`)
	exec(`DELETE FROM chat_conversations WHERE id='a'`)
	if got := files(); !slices.Equal(got, []int64{1, 4, 5}) {
		t.Fatalf("after deleting a message and a chat, files %v remain", got)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error { return ClearUnattached(ctx, tx) }); err != nil {
		t.Fatal(err)
	}
	if got := files(); !slices.Equal(got, []int64{1, 4}) {
		t.Fatalf("after clearing unattached files, %v remain", got)
	}
	// One attached and sent only now says it has gone, not that there are too many.
	if _, err := New(assistant.New(plugin.Services{Store: db, DataDir: t.TempDir()})).Attached(ctx, 1, []int64{4, 5}); !errors.Is(err, ErrGone) {
		t.Fatalf("a file since cleared was refused with %v", err)
	}
}
