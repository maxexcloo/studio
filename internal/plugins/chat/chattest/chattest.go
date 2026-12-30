// Package chattest makes the stores Chat's tests share, and reads and writes them.
package chattest

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/chat/migrations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// NewStore is a store with Chat's and the Library's tables.
var NewStore = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	if err := library.Migrate(ctx, db); err != nil {
		return err
	}
	return db.MigratePlugin(ctx, "chat", migrations.Files)
})

func Exec(t *testing.T, db *store.Store) func(string, ...any) {
	return func(query string, args ...any) {
		t.Helper()
		if err := db.Write(t.Context(), func(tx *sql.Tx) error { _, err := tx.ExecContext(t.Context(), query, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
}

func ReadString(t *testing.T, db *store.Store, query string, args ...any) (out string) {
	t.Helper()
	if err := db.Read(t.Context(), func(tx *sql.Tx) error { return tx.QueryRowContext(t.Context(), query, args...).Scan(&out) }); err != nil {
		t.Fatal(err)
	}
	return out
}

// Route is a route that reads and answers the request itself.
type Route func(http.ResponseWriter, *http.Request, accounts.Account)

// Fetch asks the route that serves files for one.
func Fetch(t *testing.T, serve Route, account, id int64, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "GET", "/", nil)
	r.SetPathValue("fileId", fmt.Sprint(id))
	for name, value := range headers {
		r.Header.Set(name, value)
	}
	w := httptest.NewRecorder()
	serve(w, r, accounts.Account{ID: account})
	return w
}

// Upload keeps a file through the route that takes them.
func Upload(t *testing.T, keep Route, account int64, name, body string) (f wire.File) {
	t.Helper()
	w := httptest.NewRecorder()
	keep(w, httptest.NewRequestWithContext(t.Context(), "POST", "/?name="+name, strings.NewReader(body)), accounts.Account{ID: account})
	if err := json.Unmarshal(w.Body.Bytes(), &f); err != nil || w.Code != 201 {
		t.Fatalf("upload answered %d %s", w.Code, w.Body)
	}
	return f
}

// OnDisk names the attached files kept in a data directory.
func OnDisk(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(dir, "chat-files"))
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// HashOf is the name a file is kept under.
func HashOf(body string) string {
	sum := sha256.Sum256([]byte(body))
	return hex.EncodeToString(sum[:])
}
