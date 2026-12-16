package library

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestBuiltInTemplatesFollowNewWordingUnlessEdited(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	kept, edited := systemTemplates[0], systemTemplates[1]
	record, err := get(ctx, db, 0, "styles", edited.ID)
	if err != nil {
		t.Fatal(err)
	}
	record.Name = "My Own"
	if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := save(ctx, tx, record, 0); return err }); err != nil {
		t.Fatal(err)
	}

	before := systemTemplates
	systemTemplates = append([]Template(nil), before...)
	t.Cleanup(func() { systemTemplates = before })
	systemTemplates[0].Instruction, systemTemplates[1].Instruction = "Newer wording.", "Newer wording."
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	items, err := entries(ctx, db, 0, "styles", "", "", store.Account{}, 100)
	if err != nil {
		t.Fatal(err)
	}
	markCustomised(items)
	for _, e := range items {
		style, _ := templateOf(e)
		switch e.ID {
		case kept.ID:
			if style.Instruction != "Newer wording." || *e.Customised {
				t.Fatalf("an unedited built-in should follow the new wording: %+v", e)
			}
		case edited.ID:
			if style.Instruction != edited.Instruction || e.Name != "My Own" || !*e.Customised {
				t.Fatalf("an edited built-in should stay as edited: %+v", e)
			}
		}
	}
}
