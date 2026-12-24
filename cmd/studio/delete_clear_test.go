package main

import (
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

// --delete-clear only counts until given the exact count, then removes clear matches, their files and
// the jobs and Recent prompts like them, leaving unclear and ordinary work.
func TestDeleteClear(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "studio"), 0o700); err != nil {
		t.Fatal(err)
	}
	for i, m := range []struct {
		prompt string
		kept   bool
	}{{"a teen, wearing lingerie", false}, {"a 15 year old, wearing lingerie", true}, {"youthful, wearing lingerie", false}, {"a lighthouse", false}} {
		path := string(rune('a'+i)) + ".png"
		if err := os.WriteFile(filepath.Join(dir, "studio", path), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		deleted := sql.NullInt64{Int64: 1, Valid: m.kept}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,deleted_at)
				VALUES (?,'image',?,64,64,0,'image/png',?,'m',1,?)`, account.ID, path, m.prompt, deleted)
			if err == nil {
				_, err = tx.ExecContext(ctx, `INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at) VALUES (?,'prompt',?,'m','image',1)`, account.ID, m.prompt)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	run := func(confirm string) (string, error) {
		var out bytes.Buffer
		err := deleteClear(ctx, dir, confirm, &out)
		return out.String(), err
	}
	if got, err := run(""); err != nil || !strings.Contains(got, "Clear: 2 media, 0 jobs, 2 Recent prompts") || !strings.Contains(got, "--delete-clear 2") {
		t.Fatalf("count: %q, %v", got, err)
	}
	if _, err := run("3"); err == nil {
		t.Fatal("a wrong count deleted")
	}
	if got, err := run("2"); err != nil || !strings.Contains(got, "Deleted: 2 media, 0 jobs, 2 Recent prompts") || strings.Contains(got, "lingerie") {
		t.Fatalf("delete: %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "studio", "a.png")); !os.IsNotExist(err) {
		t.Errorf("the clear item's file is still there: %v", err)
	}
	for _, kept := range []string{"c.png", "d.png"} {
		if _, err := os.Stat(filepath.Join(dir, "studio", kept)); err != nil {
			t.Errorf("%s went: %v", kept, err)
		}
	}
	if got, err := run(""); err != nil || !strings.Contains(got, "Clear: 0 media, 0 jobs, 0 Recent prompts") {
		t.Fatalf("after: %q, %v", got, err)
	}
}
