package briefing

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// A chat's work note counts each job once, by its newest run, and says why one failed.
func TestChatWorkNote(t *testing.T) {
	t.Parallel()
	shared, a := chattest.New(t, nil, func(string, any) {})
	s := New(shared)
	c := wire.Conversation{ID: "c"}
	if note, _, err := s.work(t.Context(), a.ID, c); err != nil || note != "" {
		t.Fatalf("a chat that queued nothing got %q, %v", note, err)
	}
	err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		for _, j := range []struct {
			status, failure string
			retryOf         any
		}{{"failed", "Model refused", nil}, {"failed", "Out of memory", 1}, {"queued", "", nil}} {
			if _, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,error,retry_of,created_at,updated_at,origin,origin_ref)
				VALUES (?,'image','flux','{}',?,?,?,0,0,'chat','c')`, a.ID, j.status, j.failure, j.retryOf); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	note, _, err := s.work(t.Context(), a.ID, c)
	if err != nil || !strings.HasPrefix(note, "\n") || !strings.Contains(note, "1 still queued") || !strings.Contains(note, "1 failed (Out of memory)") || strings.Contains(note, "Model refused") {
		t.Fatalf("note %q, %v", note, err)
	}
}
