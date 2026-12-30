package files

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// A file is on disk once, whoever uploads it, served in parts and unchanged, and to its account alone.
func TestFilesAreServedFromDisk(t *testing.T) {
	t.Parallel()
	db := chattest.NewStore(t)
	exec := chattest.Exec(t, db)
	exec(`INSERT INTO accounts(id,subject,name,role) VALUES (1,'owner','Owner','administrator'),(2,'other','Other','user')`)
	s := New(assistant.New(plugin.Services{Store: db, DataDir: t.TempDir()}))
	body := "%PDF-1.7 fixture"
	mine, theirs := chattest.Upload(t, s.Upload, 1, "paper.pdf", body), chattest.Upload(t, s.Upload, 2, "copy.pdf", body)
	if names := chattest.OnDisk(t, s.DataDir); !slices.Equal(names, []string{chattest.HashOf(body)}) {
		t.Fatalf("on disk: %v", names)
	}
	if got := chattest.ReadString(t, db, "SELECT json_group_array(length(data)||':'||size) FROM chat_files"); got != `["0:16","0:16"]` {
		t.Errorf("the rows hold %s", got)
	}
	whole := chattest.Fetch(t, s.Serve, 1, mine.ID, nil)
	h := whole.Header()
	if whole.Code != 200 || whole.Body.String() != body || h.Get("Content-Length") != "16" || h.Get("Content-Type") != PDF ||
		h.Get("Cache-Control") != "private, max-age=31536000, immutable" || h.Get("Vary") != "Cookie" || h.Get("Accept-Ranges") != "bytes" ||
		h.Get("Content-Security-Policy") != "sandbox" || !strings.Contains(h.Get("Content-Disposition"), "paper.pdf") {
		t.Errorf("served %d %q %v", whole.Code, whole.Body, h)
	}
	if again := chattest.Fetch(t, s.Serve, 1, mine.ID, map[string]string{"If-None-Match": h.Get("ETag")}); again.Code != http.StatusNotModified || again.Body.Len() != 0 {
		t.Errorf("unchanged, it answered %d %q", again.Code, again.Body)
	}
	if part := chattest.Fetch(t, s.Serve, 1, mine.ID, map[string]string{"Range": "bytes=0-4"}); part.Code != http.StatusPartialContent || part.Body.String() != "%PDF-" || part.Header().Get("Content-Range") != "bytes 0-4/16" {
		t.Errorf("a part came back %d %q", part.Code, part.Body)
	}
	if other := chattest.Fetch(t, s.Serve, 1, theirs.ID, nil); other.Code != 404 {
		t.Errorf("another account's file answered %d", other.Code)
	}
	// A file gone from disk is a 404, and the rest of its chat still gets a reply.
	if err := os.Remove(filepath.Join(s.DataDir, "chat-files", chattest.HashOf(body))); err != nil {
		t.Fatal(err)
	}
	if gone := chattest.Fetch(t, s.Serve, 1, mine.ID, nil); gone.Code != 404 || gone.Header().Get("Cache-Control") != "" {
		t.Errorf("a missing file answered %d %v", gone.Code, gone.Header())
	}
	m := wire.Message{Files: []wire.File{mine}}
	if err := s.AddTo(t.Context(), 1, &m, true); err != nil || !strings.Contains(m.ChatMessage.Content, "no longer in Studio") {
		t.Errorf("the model read %q (%v)", m.ChatMessage.Content, err)
	}
}
