package items_test

import (
	"database/sql"
	"maps"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A model's uses are the gallery items it made for the account, counted together under every spelling
// the Library knows of it.
func TestModelUsesCountWhatTheAccountMade(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	person, err := s.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Models.ReplaceLibraryNames(ctx, []models.LibraryName{{Kind: "model", Alias: "old-name", ID: "gum", Name: "Gum"}, {Kind: "model", Alias: "gum", ID: "gum", Name: "Gum"}}); err != nil {
		t.Fatal(err)
	}
	if err := s.Write(ctx, func(tx *sql.Tx) error {
		for i, m := range []struct {
			account         int64
			model, origin   string
			hidden, deleted any
		}{
			{person.ID, "gum", "chat", 0, nil},
			{person.ID, "old-name", "dream", 0, nil},
			{person.ID, "wattle", "composer", 0, nil},
			{person.ID, "wattle", "upload", 0, nil},
			{person.ID, "wattle", "composer", 1, nil},
			{person.ID, "wattle", "composer", 0, 9},
			{person.ID, "", "composer", 0, nil},
			{other.ID, "gum", "composer", 0, nil},
		} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,hidden,deleted_at)
				VALUES (?,'image',?,1,1,0,'image/png','',?,?,?,?,?)`, m.account, string(rune('a'+i)), m.model, i+1, m.origin, m.hidden, m.deleted); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	got, err := s.Items.ModelUses(ctx, person.ID)
	if want := map[string]items.ModelUse{"gum": {2, 2}, "old-name": {2, 2}, "wattle": {1, 3}}; err != nil || !maps.Equal(got, want) {
		t.Fatalf("uses %v, %v; want %v", got, err, want)
	}
}
