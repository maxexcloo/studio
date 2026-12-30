package accounts_test

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestSaveSessionCapsNewestFiftyPerAccount(t *testing.T) {
	t.Parallel()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.Account(t.Context(), "a", "A")
	if err != nil {
		t.Fatal(err)
	}
	b, err := db.Accounts.Account(t.Context(), "b", "B")
	if err != nil {
		t.Fatal(err)
	}
	// Each session was last used a second after the one before, all before the next starts.
	base := time.Now().Add(-time.Hour).Unix()
	for i := range 55 {
		hash := accounts.TokenHash(fmt.Sprintf("a-%02d", i))
		if err := db.Accounts.SaveSession(t.Context(), a.ID, hash, ""); err != nil {
			t.Fatal(err)
		}
		if err := db.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(t.Context(), "UPDATE sessions SET used_at=? WHERE token_hash=?", base+int64(i), hash)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Accounts.SaveSession(t.Context(), b.ID, accounts.TokenHash("b-0"), ""); err != nil {
		t.Fatal(err)
	}
	devices, err := db.Accounts.SessionDevices(t.Context(), a.ID, "")
	if err != nil || len(devices) != 50 {
		t.Fatalf("account a sessions = %d (%v), want 50", len(devices), err)
	}
	if _, _, err := db.Accounts.Session(t.Context(), accounts.TokenHash("a-00")); err == nil {
		t.Error("oldest session should have been evicted")
	}
	if _, _, err := db.Accounts.Session(t.Context(), accounts.TokenHash("a-54")); err != nil {
		t.Errorf("newest session missing: %v", err)
	}
	if _, _, err := db.Accounts.Session(t.Context(), accounts.TokenHash("b-0")); err != nil {
		t.Errorf("other account session evicted: %v", err)
	}
}
