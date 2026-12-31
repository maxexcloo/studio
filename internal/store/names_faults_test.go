package store_test

import (
	"bytes"
	"database/sql"
	"log/slog"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Names a fault hides fall back to their IDs, and Studio's log says why.
func TestNamesAFaultHidesAreLogged(t *testing.T) {
	db := testsqlite.OpenStore(t)
	if err := db.Models.ReplaceLibraryNames(t.Context(), []models.LibraryName{{Kind: "model", Alias: "ash", ID: "ash", Name: "Ash"}, {Kind: "model", Alias: "gum", ID: "gum", Name: "Gum"}}); err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	logged := func(want string) {
		t.Helper()
		if got := logs.String(); (want == "") != (got == "") || !strings.Contains(got, want) {
			t.Errorf("logged %q, want %q", got, want)
		}
		logs.Reset()
	}
	if got := db.Models.LibraryName(t.Context(), "model", "unknown"); got != "unknown" {
		t.Errorf("a model without a record is named %q", got)
	}
	logged("")
	t.Run("cut short", func(t *testing.T) {
		testsqlite.CutShort(t, db, "FROM library_names")
		db.Models.LibraryNames(t.Context(), "model")
		logged(testsqlite.ErrCut.Error())
	})
	if err := db.Write(t.Context(), func(tx *sql.Tx) error { _, err := tx.Exec("DROP TABLE library_names"); return err }); err != nil {
		t.Fatal(err)
	}
	if got := db.Models.LibraryName(t.Context(), "model", "gum"); got != "gum" {
		t.Errorf("a model whose name can't be read is named %q", got)
	}
	logged("no such table")
	db.Models.LibraryNames(t.Context(), "model")
	logged("no such table")
}
