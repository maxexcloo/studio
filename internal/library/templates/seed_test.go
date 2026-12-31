package templates

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestBuiltInTemplatesFollowNewWordingUnlessEdited(t *testing.T) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	kept, edited := systemTemplates[0], systemTemplates[1]
	record, err := records.Get(ctx, db, 0, "styles", edited.ID)
	if err != nil {
		t.Fatal(err)
	}
	record.Name = "My Own"
	if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := records.Save(ctx, tx, record, 0); return err }); err != nil {
		t.Fatal(err)
	}

	before := systemTemplates
	systemTemplates = append([]Template(nil), before...)
	t.Cleanup(func() { systemTemplates = before })
	systemTemplates[0].Instruction, systemTemplates[1].Instruction = "Newer wording.", "Newer wording."
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	items, err := records.Entries(ctx, db, 0, "styles", "", "", accounts.Account{}, 100)
	if err != nil {
		t.Fatal(err)
	}
	MarkCustomised(items)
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

// A record edited before templates said what they are made for gains it once, keeping its words and
// its review.
func TestAnEditedBuiltInGainsWhatItIsMadeForOnce(t *testing.T) {
	ctx, db := t.Context(), templateStore(t)
	const id = "animate:quick-cuts"
	strip := func(table, column string) string {
		return "UPDATE " + table + " SET " + column + "=json_remove(" + column + ",'$." + map[bool]string{true: "data."}[column == "entry"] + "needs','$." + map[bool]string{true: "data."}[column == "entry"] + "speech') WHERE id=?"
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, query := range []string{strip("library_items", "data"), strip("library_style_seeds", "entry"), "UPDATE library_items SET name='Mine' WHERE id=?"} {
			if _, err := tx.Exec(query, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	read := func() Template {
		t.Helper()
		if err := Seed(ctx, db); err != nil {
			t.Fatal(err)
		}
		found, err := Find(ctx, db, accounts.Account{}, "animate", id)
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	if got := read(); got.Name != "Mine" || got.Needs != NeedCuts || got.Speech != SpeechOpen || got.Unreviewed {
		t.Fatalf("an edited built-in gained %+v", got)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.Exec(strip("library_items", "data"), id); return err }); err != nil {
		t.Fatal(err)
	}
	if got := read(); got.Needs != "" || got.Speech != "" {
		t.Fatalf("what someone took out came back: %+v", got)
	}
}

func TestRetiredBuiltInsRemoveUneditedAndKeepCustomAndNonBuiltIns(t *testing.T) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	account, err := db.Accounts.Account(ctx, "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	unedited, customised := systemTemplates[0].ID, systemTemplates[1].ID
	rec, err := records.Get(ctx, db, 0, "styles", customised)
	if err != nil {
		t.Fatal(err)
	}
	rec.Name = "My Customised Template"
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := records.Save(ctx, tx, rec, account.ID); err != nil {
			return err
		}
		_, err := records.Save(ctx, tx, records.Entry{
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
	if err := migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	all := accounts.Account{Access: accounts.Access{Features: map[string]bool{"uncensoredModels": true}}}
	byID := map[string]records.Entry{}
	for after := ""; ; {
		page, err := records.Entries(ctx, db, 0, "styles", "", after, all, 100)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range page {
			byID[e.ID] = e
		}
		if len(page) < 100 {
			break
		}
		after = page[len(page)-1].ID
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
