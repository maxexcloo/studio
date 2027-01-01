// Package civitaitest makes what the tests of Civitai's parts share: an account in a store with Civitai's
// tables, beside a fake Civitai that holds its collections, and pictures to download.
package civitaitest

import (
	"bytes"
	"context"
	"database/sql"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/migrations"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Pictures answers every download with one file.
type Pictures struct{ PNG []byte }

func (p Pictures) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(p.PNG)), Header: http.Header{}}, nil
}

// Fixture is a Studio account beside a fake Civitai account, and what a part is made from.
type Fixture struct {
	T        *testing.T
	Services plugin.Services
	Client   *remote.Client
	Civitai  *Civitai
	Account  accounts.Account
}

func New(t *testing.T) *Fixture {
	civitai := &Civitai{Collections: map[int64]*Collection{}, Gone: map[int64]bool{}, Calls: map[string]int{},
		Files: map[string]Upload{}, Posts: map[int64]*Post{}}
	upstream := httptest.NewServer(civitai)
	t.Cleanup(upstream.Close)
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := db.MigratePlugin(t.Context(), "civitai", migrations.Files); err != nil {
		t.Fatal(err)
	}
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	f := &Fixture{T: t, Client: client, Civitai: civitai, Account: account}
	f.Services.Store, f.Services.DataDir, f.Services.Context = db, dir, context.Background()
	f.Services.Publish = func(int64, string, any) error { return nil }
	return f
}

func (f *Fixture) Exec(query string, args ...any) {
	f.T.Helper()
	if err := f.Services.Store.Write(f.T.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(f.T.Context(), query, args...)
		return err
	}); err != nil {
		f.T.Fatal(err)
	}
}

// Save puts items in a list of the account's, making the list.
func (f *Fixture) Save(list int64, name, kind string, ids ...int64) {
	f.Exec("INSERT OR IGNORE INTO civitai_lists(id,account_id,name) VALUES (?,?,?)", list, f.Account.ID, name)
	for _, id := range ids {
		f.Exec("INSERT OR IGNORE INTO civitai_bookmarks(account_id,kind,id,saved_at) VALUES (?,?,?,1)", f.Account.ID, kind, id)
		f.Exec("INSERT INTO civitai_list_items VALUES (?,?,?,?)", list, f.Account.ID, kind, id)
	}
}

func (f *Fixture) Want(what string, got, want map[string]string) {
	f.T.Helper()
	if !maps.Equal(got, want) {
		f.T.Fatalf("%s: got %v, want %v", what, got, want)
	}
}
