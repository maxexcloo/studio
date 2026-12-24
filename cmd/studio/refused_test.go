package main

import (
	"bytes"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

// find-refused counts matches by the youth term, people apart from other words, and never prints
// a prompt.
func TestFindRefusedCountsByTerm(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	for _, prompt := range []string{"a teen, wearing lingerie", "a minor, wearing lingerie", "minor imperfections, wearing lingerie", "a lighthouse"} {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image','a.png',64,64,0,'image/png',?,'m',1)`, account.ID, prompt)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	var out bytes.Buffer
	if err := findRefused(ctx, dir, &out); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	for _, want := range []string{"Media: 2", "Ages & people: teen 1", "Other words: minor 1", "IDs: 1 2"} {
		if !strings.Contains(got, want) {
			t.Errorf("output lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "lingerie") {
		t.Errorf("output prints a prompt:\n%s", got)
	}
}
