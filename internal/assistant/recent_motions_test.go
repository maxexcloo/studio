package assistant

import (
	"bytes"
	"database/sql"
	"log/slog"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Motion ideas are kept apart from what could be read of the latest videos, and Studio's log says when
// a fault hid some.
func TestRecentMotionsAFaultHidesAreLogged(t *testing.T) {
	s, a := testService(t, nil)
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		for _, prompt := range []string{"she waves", "he turns away"} {
			if _, err := tx.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'video','x',1,1,1,'video/mp4',?,'m',0)`, a.ID, prompt); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := s.recentMotions(t.Context(), a.ID); len(got) != 2 {
		t.Fatalf("recent motions %q", got)
	}
	testsqlite.CutShort(t, s.Store, "SELECT prompt FROM media")
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	if got := s.recentMotions(t.Context(), a.ID); len(got) != 1 || !strings.Contains(logs.String(), testsqlite.ErrCut.Error()) {
		t.Errorf("recent motions %q, logged %q", got, logs.String())
	}
}
