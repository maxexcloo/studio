package modelrecords

import (
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A model's record says what it does best, and when it joined the Library or was last turned back on.
func TestAModelsRecordSaysWhatItDoesBestAndWhenItJoined(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := librarytest.Store(t)
	if err := records.Import(ctx, db, []records.Entry{
		{Kind: "models", ID: "harbour", Name: "Harbour", Description: "Boats and weather", Data: []byte(`{"kind":"image","tags":["fog","rope"],"guidance":"Name the light."}`)},
		{Kind: "models", ID: "bare", Name: "Bare", Data: []byte(`{"kind":"image"}`)},
		{Kind: "models", ID: "held", Name: "Held", Description: "Kept back", Uncensored: true, Data: []byte(`{"kind":"image"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	for model, want := range map[string]string{"harbour": "Boats and weather; tags: fog, rope; guidance: Name the light.", "bare": "", "held": "", "gone": ""} {
		if got, err := Strengths(ctx, db, accounts.Account{}, model); err != nil || got != want {
			t.Errorf("%s: %q, %v; want %q", model, got, err, want)
		}
	}
	var added map[string]int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, query := range []string{
			`UPDATE library_item_versions SET saved_at=10 WHERE kind='models'`,
			`UPDATE library_items SET description='Boats',version=version+1 WHERE id='harbour'`,
			`UPDATE library_items SET data=json_set(data,'$.enabled',json('false')),version=version+1 WHERE id='bare'`,
			`UPDATE library_items SET data=json_remove(data,'$.enabled'),version=version+1 WHERE id='bare'`,
			`UPDATE library_item_versions SET saved_at=20 WHERE kind='models' AND id='harbour' AND saved_at!=10`,
			`UPDATE library_item_versions SET saved_at=30 WHERE kind='models' AND id='bare' AND saved_at!=10`,
		} {
			if _, err := tx.ExecContext(ctx, query); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { added, err = Added(ctx, tx); return err }); err != nil {
		t.Fatal(err)
	}
	if added["harbour"] != 10 || added["bare"] != 30 {
		t.Errorf("a model is as new as its first save or its last turning back on: %v", added)
	}
}
