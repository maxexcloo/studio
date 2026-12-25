package library

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestBuiltInTemplatesFollowNewWordingUnlessEdited(t *testing.T) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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

func TestRetiredBuiltInsRemoveUneditedAndKeepCustomAndNonBuiltIns(t *testing.T) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(ctx, "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	unedited, customised := systemTemplates[0].ID, systemTemplates[1].ID
	rec, err := get(ctx, db, 0, "styles", customised)
	if err != nil {
		t.Fatal(err)
	}
	rec.Name = "My Customised Template"
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := save(ctx, tx, rec, account.ID); err != nil {
			return err
		}
		_, err := save(ctx, tx, Entry{
			Kind: "styles", ID: "improve:custom-restricted", Name: "Custom Restricted",
			Description: "Kept across upgrades", Uncensored: true,
			Data: []byte(`{"kind":"improve","instruction":"Keep my custom instruction."}`),
		}, account.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	before := systemTemplates
	systemTemplates = append([]Template(nil), before[2:]...)
	t.Cleanup(func() { systemTemplates = before })
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	all := store.Account{Access: store.Access{Features: map[string]bool{"uncensoredModels": true}}}
	items, err := entries(ctx, db, 0, "styles", "", "", all, 100)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]Entry{}
	for _, e := range items {
		byID[e.ID] = e
	}
	if _, ok := byID[unedited]; ok {
		t.Fatalf("unedited retired built-in %q should have been removed", unedited)
	}
	if got, ok := byID[customised]; !ok || got.Name != "My Customised Template" {
		t.Fatalf("user-customised retired built-in %q should stay intact: %+v", customised, got)
	}
	if got, ok := byID["improve:custom-restricted"]; !ok || !got.Uncensored {
		t.Fatalf("non-built-in restricted template should stay intact: %+v", got)
	}
}
