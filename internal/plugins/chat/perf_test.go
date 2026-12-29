package chat

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func execIn(t *testing.T, db *store.Store) func(string, ...any) {
	return func(query string, args ...any) {
		t.Helper()
		if err := db.Write(t.Context(), func(tx *sql.Tx) error { _, err := tx.ExecContext(t.Context(), query, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
}

func readString(t *testing.T, db *store.Store, query string, args ...any) (out string) {
	t.Helper()
	if err := db.Read(t.Context(), func(tx *sql.Tx) error { return tx.QueryRowContext(t.Context(), query, args...).Scan(&out) }); err != nil {
		t.Fatal(err)
	}
	return out
}

func fetch(t *testing.T, s *service, account, id int64, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "GET", "/", nil)
	r.SetPathValue("fileId", fmt.Sprint(id))
	for name, value := range headers {
		r.Header.Set(name, value)
	}
	w := httptest.NewRecorder()
	s.file(w, r, store.Account{ID: account})
	return w
}

func upload(t *testing.T, s *service, account int64, name, body string) File {
	t.Helper()
	w := httptest.NewRecorder()
	s.upload(w, httptest.NewRequestWithContext(t.Context(), "POST", "/?name="+name, strings.NewReader(body)), store.Account{ID: account})
	var f File
	if err := json.Unmarshal(w.Body.Bytes(), &f); err != nil || w.Code != 201 {
		t.Fatalf("upload answered %d %s", w.Code, w.Body)
	}
	return f
}

func onDisk(t *testing.T, s *service) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(s.DataDir, "chat-files"))
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// An upgrade finds the files, previews and words of chats saved before it, and a file kept in the
// database still opens.
func TestPerfMigrationKeepsWhatWasThere(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	source, _ := fs.Sub(embedded, "migrations")
	if err := db.MigratePlugin(ctx, "chat", testsqlite.MigrationsBefore(t, source, "173")); err != nil {
		t.Fatal(err)
	}
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,head) VALUES ('c',1,'C','m','idle','','t',1,3)`)
	exec(`INSERT INTO chat_files(id,account_id,name,mime,data,created_at) VALUES (1,1,'a.txt','text/plain',CAST('Tide at six.' AS BLOB),1),(2,1,'b.txt','text/plain',CAST('x' AS BLOB),1)`)
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,queue) VALUES
		(1,'c','t','user','Read the almanac','{"files":[{"id":1},{"id":99}]}',''),(2,'c','t','tool','almanac','{}',''),
		(3,'c','t','assistant','','{}',''),(4,'c','t','user','waits','{"files":[{"id":2}]}','next')`)
	if err := db.MigratePlugin(ctx, "chat", source); err != nil {
		t.Fatal(err)
	}
	if got := readString(t, db, "SELECT json_group_array(message_id||':'||file_id) FROM chat_message_files"); got != `["1:1","4:2"]` {
		t.Errorf("attached %s", got)
	}
	s := &service{Service: assistant.New(plugin.Services{Store: db, DataDir: t.TempDir()})}
	list, _, err := s.list(ctx, 1, false, listing{Query: "ALMANAC"}, "", 10)
	if err != nil || len(list) != 1 || list[0].Preview != "Read the almanac" || list[0].Match == nil || list[0].Match.MessageID != 1 {
		t.Errorf("search found %+v (%v)", list, err)
	}
	w := fetch(t, s, 1, 1, nil)
	if w.Code != 200 || w.Body.String() != "Tide at six." || w.Header().Get("ETag") == "" {
		t.Errorf("the file in the database came back %d %q", w.Code, w.Body)
	}
	attached, err := s.attachedFiles(ctx, 1, []int64{1})
	if err != nil || attached[0].Size != 12 {
		t.Errorf("attached %+v (%v)", attached, err)
	}
	m := Message{Files: []File{{ID: 1}}}
	if err := s.withFiles(ctx, 1, &m, false); err != nil || !strings.Contains(m.ChatMessage.Content, "Tide at six.") {
		t.Errorf("the model read %q (%v)", m.ChatMessage.Content, err)
	}
	s.sweepFiles(ctx)
	if got := readString(t, db, "SELECT count(*) FROM chat_files"); got != "2" {
		t.Errorf("%s files remain", got)
	}
}

// A file is on disk once, whoever uploads it, served in parts and unchanged, and to its account alone.
func TestFilesAreServedFromDisk(t *testing.T) {
	t.Parallel()
	db := newChatStore(t)
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator'),(2,'other','Other','user')`)
	s := &service{Service: assistant.New(plugin.Services{Store: db, DataDir: t.TempDir()})}
	body := "%PDF-1.7 fixture"
	mine, theirs := upload(t, s, 1, "paper.pdf", body), upload(t, s, 2, "copy.pdf", body)
	if names := onDisk(t, s); !slices.Equal(names, []string{hashOf([]byte(body))}) {
		t.Fatalf("on disk: %v", names)
	}
	if got := readString(t, db, "SELECT json_group_array(length(data)||':'||size) FROM chat_files"); got != `["0:16","0:16"]` {
		t.Errorf("the rows hold %s", got)
	}
	whole := fetch(t, s, 1, mine.ID, nil)
	h := whole.Header()
	if whole.Code != 200 || whole.Body.String() != body || h.Get("Content-Length") != "16" || h.Get("Content-Type") != pdf ||
		h.Get("Cache-Control") != "private, max-age=31536000, immutable" || h.Get("Vary") != "Cookie" || h.Get("Accept-Ranges") != "bytes" ||
		h.Get("Content-Security-Policy") != "sandbox" || !strings.Contains(h.Get("Content-Disposition"), "paper.pdf") {
		t.Errorf("served %d %q %v", whole.Code, whole.Body, h)
	}
	if again := fetch(t, s, 1, mine.ID, map[string]string{"If-None-Match": h.Get("ETag")}); again.Code != http.StatusNotModified || again.Body.Len() != 0 {
		t.Errorf("unchanged, it answered %d %q", again.Code, again.Body)
	}
	if part := fetch(t, s, 1, mine.ID, map[string]string{"Range": "bytes=0-4"}); part.Code != http.StatusPartialContent || part.Body.String() != "%PDF-" || part.Header().Get("Content-Range") != "bytes 0-4/16" {
		t.Errorf("a part came back %d %q", part.Code, part.Body)
	}
	if other := fetch(t, s, 1, theirs.ID, nil); other.Code != 404 {
		t.Errorf("another account's file answered %d", other.Code)
	}
	// A file gone from disk is a 404, and the rest of its chat still gets a reply.
	if err := os.Remove(s.filePath(hashOf([]byte(body)))); err != nil {
		t.Fatal(err)
	}
	if gone := fetch(t, s, 1, mine.ID, nil); gone.Code != 404 || gone.Header().Get("Cache-Control") != "" {
		t.Errorf("a missing file answered %d %v", gone.Code, gone.Header())
	}
	m := Message{Files: []File{mine}}
	if err := s.withFiles(t.Context(), 1, &m, true); err != nil || !strings.Contains(m.ChatMessage.Content, "no longer in Studio") {
		t.Errorf("the model read %q (%v)", m.ChatMessage.Content, err)
	}
}

// A file leaves the disk with the last row that has it, however that row goes.
func TestUnusedFilesLeaveTheDisk(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newChatStore(t)
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator'),(2,'other','Other','user')`)
	s := &service{Service: assistant.New(plugin.Services{Store: db, DataDir: t.TempDir(), Publish: func(int64, string, any) error { return nil }})}
	left := func(want ...string) {
		t.Helper()
		hashes := []string{}
		for _, body := range want {
			hashes = append(hashes, hashOf([]byte(body)))
		}
		slices.Sort(hashes)
		if got := onDisk(t, s); !slices.Equal(got, hashes) {
			t.Fatalf("on disk %v, want %v", got, want)
		}
	}
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('a',1,'A','m','idle','','t',0),('b',1,'B','m','idle','','t',0)`)
	attach := func(conversation string, files ...File) (m Message) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			saved, err := appendMessages(ctx, tx, Conversation{ID: conversation, Turn: "t"}, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Read"}, Files: files})
			if err == nil {
				m = saved[0]
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return m
	}
	one, shared, theirs := upload(t, s, 1, "one.txt", "one"), upload(t, s, 1, "shared.txt", "shared"), upload(t, s, 2, "one.txt", "one")
	upload(t, s, 1, "loose.txt", "loose")
	message := attach("a", one, shared)
	attach("b", shared)
	if err := os.WriteFile(s.filePath(hashOf([]byte("cut")))+".part", []byte("c"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.filePath("notes"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	s.sweepFiles(ctx)
	if err := os.Remove(s.filePath("notes")); err != nil {
		t.Fatal("a file that isn't Chat's went")
	}
	left("one", "shared", "loose")
	a := store.Account{ID: 1}
	if _, err := s.remove(ctx, a, messagePath{conversationPath{"a"}, message.ID}); err != nil {
		t.Fatal(err)
	}
	// Another account still has "one", and another chat "shared".
	left("one", "shared", "loose")
	if _, err := s.deleteConversation(ctx, a, conversationPath{"b"}); err != nil {
		t.Fatal(err)
	}
	left("one", "loose")
	exec(`UPDATE chat_files SET created_at=1 WHERE name='loose.txt'`)
	if err := db.Write(ctx, func(tx *sql.Tx) error { return clearUnattached(ctx, tx) }); err != nil {
		t.Fatal(err)
	}
	s.sweepFiles(ctx)
	left("one")
	if err := db.DeleteAccount(ctx, 1, 2); err != nil {
		t.Fatal(err)
	}
	if err := db.EraseAccount(ctx, 2); err != nil {
		t.Fatal(err)
	}
	s.sweepFiles(ctx)
	left()
	if w := fetch(t, s, 2, theirs.ID, nil); w.Code != 404 {
		t.Errorf("an erased account's file answered %d", w.Code)
	}
}

// What a message attaches follows edits to its value.
func TestMessageFilesFollowTheMessage(t *testing.T) {
	t.Parallel()
	db := newChatStore(t)
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('a',1,'A','m','idle','','t',0)`)
	exec(`INSERT INTO chat_files(id,account_id,name,mime,data) VALUES (1,1,'1','text/plain','x'),(2,1,'2','text/plain','x')`)
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,value) VALUES (1,'a','t','user','{"files":[{"id":1},{"id":1}]}'),
		(2,'a','t','assistant','{"tool_calls":[{"function":{"arguments":"\"files\""}}]}')`)
	const attached = "SELECT json_group_array(message_id||':'||file_id) FROM chat_message_files"
	if got := readString(t, db, attached); got != `["1:1"]` {
		t.Errorf("attached %s", got)
	}
	exec(`UPDATE chat_messages SET value='{"files":[{"id":2}]}' WHERE id=1`)
	if got := readString(t, db, attached); got != `["1:2"]` {
		t.Errorf("after an edit, attached %s", got)
	}
}

// A chat's preview is its newest text on show, whatever changed it.
func TestPreviewFollowsTheThread(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newChatStore(t)
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('a',1,'A','m','idle','','t',0)`)
	c := Conversation{ID: "a", Turn: "t"}
	add := func(role, content, queue string) (m Message) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
			m, err = putMessage(ctx, tx, c, Message{ChatMessage: radiance.ChatMessage{Role: role, Content: content}, Queue: queue})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return m
	}
	want := func(preview string) {
		t.Helper()
		if got := readString(t, db, "SELECT preview FROM chat_conversations WHERE id='a'"); got != preview {
			t.Errorf("preview %q, want %q", got, preview)
		}
	}
	first := add("user", "First", "")
	want("First")
	reply := add("assistant", strings.Repeat("é", 300), "")
	want(strings.Repeat("é", 200))
	add("tool", "result", "")
	add("user", "waits", "next")
	want(strings.Repeat("é", 200))
	reply.Content = "Shorter"
	if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := putMessage(ctx, tx, c, reply); return err }); err != nil {
		t.Fatal(err)
	}
	want("Shorter")
	exec("DELETE FROM chat_messages WHERE id=?", reply.ID)
	want("First")
	exec("UPDATE chat_conversations SET head=0 WHERE id='a'")
	want("")
	exec("UPDATE chat_conversations SET head=? WHERE id='a'", first.ID)
	want("First")
}

// Search finds words and their beginnings in the account's own chats, naming the match on show over a newer one
// on another version, and forgets what is edited or deleted.
func TestSearchReadsTheIndex(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newChatStore(t)
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator'),(2,'other','Other','user')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES
		('a',1,'A','m','idle','','t',3),('b',1,'B','m','idle','','t',2),('q',1,'Q','m','idle','','t',1),('other',2,'O','m','idle','','t',1)`)
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,content,value,parent,queue) VALUES
		(1,'a','t','user','A lighthouse','{}',0,''),(2,'a','t','assistant','Say "light" or 50%','{}',1,''),(3,'a','t','assistant','No lighthouses','{}',1,''),
		(4,'b','t','user','Hello','{}',0,''),(5,'b','t','assistant','Old lighthouse','{}',4,''),(6,'b','t','assistant','New 明日は晴れる','{}',4,''),
		(7,'q','t','user','Hi','{}',0,''),(8,'q','t','user','Lighthouse','{}',0,'next'),(9,'other','t','user','Lighthouse','{}',0,'')`)
	exec(`UPDATE chat_conversations SET head=CASE id WHEN 'a' THEN 2 WHEN 'b' THEN 6 WHEN 'q' THEN 7 ELSE 9 END`)
	s := &service{Service: assistant.New(plugin.Services{Store: db})}
	search := func(query string) string {
		t.Helper()
		list, _, err := s.list(ctx, 1, false, listing{Query: query}, "", 10)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, c := range list {
			at := "-"
			if c.Match != nil {
				at = fmt.Sprint(c.Match.MessageID)
			}
			out = append(out, c.ID+at)
		}
		return strings.Join(out, " ")
	}
	for query, want := range map[string]string{
		"light":       "a2 b5 q-",
		"LIGHTHOUSES": "a3",
		"old light":   "b5",
		"light old":   "",
		`"light"`:     "a2",
		"50%":         "a2",
		"0%":          "a2",
		"hi":          "q7",
		"gh":          "a2 b5 q-",
		"light OR":    "",
		"\" OR":       "a2",
		"nowhere":     "",
		"---":         "",
		"明日":          "b6",
		"晴れる":         "b6",
	} {
		if got := search(query); got != want {
			t.Errorf("%q found %q, want %q", query, got, want)
		}
	}
	exec(`UPDATE chat_messages SET content='A harbour' WHERE id=1`)
	exec(`DELETE FROM chat_messages WHERE id=5`)
	if got := search("lighthouse"); got != "a3 q-" {
		t.Errorf("after an edit and a delete, found %q", got)
	}
	exec(`DELETE FROM chat_conversations WHERE id='a'`)
	exec(`INSERT INTO chat_search(chat_search, rank) VALUES ('integrity-check', 0)`)
	if got := readString(t, db, `SELECT json_group_array(rowid) FROM chat_search WHERE chat_search MATCH 'light*'`); got != "[8,9]" {
		t.Errorf("the index still holds %s", got)
	}
}

// A page's versions are the same as the whole thread's would give, read from its own parents alone.
func TestVersionsReadOnlyThePage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newChatStore(t)
	exec := execIn(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator')`)
	exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('a',1,'A','m','idle','','t',0),('b',1,'B','m','idle','','t',0)`)
	exec(`INSERT INTO chat_messages(id,conversation_id,turn,role,value,parent,queue) VALUES (1,'a','t','user','{}',0,''),(2,'a','t','assistant','{}',1,''),
		(3,'a','t','assistant','{}',1,''),(4,'a','t','user','{}',3,''),(5,'a','t','user','{}',0,''),(6,'b','t','user','{}',0,''),(7,'a','t','user','{}',0,'next')`)
	items := []Message{}
	for id, role := range []string{1: "user", 3: "assistant", 4: "user"} {
		if role != "" {
			items = append(items, Message{ID: int64(id), ChatMessage: radiance.ChatMessage{Role: role}})
		}
	}
	items = append(items, Message{ID: 7, Queue: "next", ChatMessage: radiance.ChatMessage{Role: "user"}})
	var plan string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := versions(ctx, tx, "a", items); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "EXPLAIN QUERY PLAN "+siblingsQuery, "a", "[1,3,4]")
		if err != nil {
			return err
		}
		steps, err := store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var a, b, c int
			var detail string
			return detail, rows.Scan(&a, &b, &c, &detail)
		})
		plan = strings.Join(steps, "\n")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if v := items[0].Versions; v == nil || v.Index != 1 || !slices.Equal(v.IDs, []int64{1, 5}) {
		t.Errorf("the first message has %+v", v)
	}
	if v := items[1].Versions; v == nil || v.Index != 2 || v.Count != 2 || !slices.Equal(v.IDs, []int64{2, 3}) {
		t.Errorf("the reply has %+v", v)
	}
	if items[2].Versions != nil || items[3].Versions != nil {
		t.Errorf("messages without versions have %+v and %+v", items[2].Versions, items[3].Versions)
	}
	if !strings.Contains(plan, "chat_message_children (conversation_id=? AND parent=?)") {
		t.Errorf("versions reads\n%s", plan)
	}
}

// The first page of the list is read in order from its index.
func TestListReadsItsIndex(t *testing.T) {
	t.Parallel()
	db := newChatStore(t)
	for _, order := range []string{"updated_at DESC,id DESC", "updated_at ASC,id ASC"} {
		if err := db.Read(t.Context(), func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(t.Context(), "EXPLAIN QUERY PLAN SELECT id FROM chat_conversations WHERE account_id=1 AND pinned=0 AND head<>0 ORDER BY "+order+" LIMIT 100")
			if err != nil {
				return err
			}
			steps, err := store.Collect(rows, func(rows *sql.Rows) (string, error) {
				var a, b, c int
				var detail string
				return detail, rows.Scan(&a, &b, &c, &detail)
			})
			if len(steps) != 1 || !strings.Contains(steps[0], "chat_conversations_list") {
				t.Errorf("%s reads %v", order, steps)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}
