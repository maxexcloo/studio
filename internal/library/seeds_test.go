package library

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/migrations"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

const qwenSeed = "qwen-image-2.1-iq8r"

// defaultSteps is the step count a model's record sets, or nil where its card's stands.
func defaultSteps(t *testing.T, db *store.Store, id string) (steps *int, e records.Entry) {
	t.Helper()
	e, err := records.Get(t.Context(), db, 0, records.ModelKind, id)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT ? ->> '$.defaults.num_inference_steps'", string(e.Data)).Scan(&steps)
	}); err != nil {
		t.Fatal(err)
	}
	return steps, e
}

func TestTheQwenSeedLeavesStepsToItsCard(t *testing.T) {
	t.Parallel()
	db := librarytest.Store(t)
	if err := Seed(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if steps, _ := defaultSteps(t, db, qwenSeed); steps != nil {
		t.Errorf("the seed sets %d steps over its card's", *steps)
	}
}

// Only the seed as Studio wrote it gives up its steps: one a person saved keeps theirs.
func TestTheQwenStepsMigrationLeavesEditedRecords(t *testing.T) {
	t.Parallel()
	const seeded = `{"kind":"image","defaults":{"size":"1024x1024","num_inference_steps":28}}`
	for name, test := range map[string]struct {
		id, data string
		edits    int
		by       int64
		steps    int
	}{
		"unedited":                 {id: qwenSeed, data: seeded},
		"edited, steps kept":       {id: qwenSeed, data: seeded, edits: 1, steps: 28},
		"written by a person":      {id: qwenSeed, data: seeded, by: 1, steps: 28},
		"other steps":              {id: qwenSeed, data: `{"kind":"image","defaults":{"num_inference_steps":30}}`, steps: 30},
		"another model's 28 steps": {id: "another", data: seeded, steps: 28},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(db.Close)
			if _, err := db.Accounts.SignIn(ctx, "fixture", "Fixture", true); err != nil {
				t.Fatal(err)
			}
			if err := db.MigratePlugin(ctx, "library", testsqlite.MigrationsBefore(t, migrations.Files, "162")); err != nil {
				t.Fatal(err)
			}
			var before records.Entry
			if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
				before, err = records.Save(ctx, tx, records.Entry{Kind: records.ModelKind, ID: test.id, Name: "Qwen Image 2.1", Data: []byte(test.data), Review: true}, test.by)
				for range test.edits {
					if err == nil {
						before.Review = true
						before, err = records.Save(ctx, tx, before, 0)
					}
				}
				return err
			}); err != nil {
				t.Fatal(err)
			}
			if err := Migrate(ctx, db); err != nil {
				t.Fatal(err)
			}
			steps, after := defaultSteps(t, db, test.id)
			if test.steps != 0 {
				if steps == nil || *steps != test.steps || after.Version != before.Version {
					t.Fatalf("a record to keep changed: %s at version %d", after.Data, after.Version)
				}
				return
			}
			if steps != nil || after.Version != before.Version+1 || string(after.Data) != `{"kind":"image","defaults":{"size":"1024x1024"}}` {
				t.Fatalf("the seed didn't follow its card: %s at version %d", after.Data, after.Version)
			}
			if waiting, err := db.Models.Unreviewed(ctx, records.ModelKind); err != nil || waiting[test.id] {
				t.Fatalf("the seed waits for review: %v", err)
			}
		})
	}
}

// Every template and model a new Studio starts with could be saved again as it is.
func TestWhatStudioStartsWithIsValid(t *testing.T) {
	t.Parallel()
	db := librarytest.Store(t)
	if err := Seed(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	l := newLibrary(plugin.Services{Store: db, Radiance: radiance.New("http://radiance.invalid", "")}, nil, nil)
	admin := accounts.Account{Role: accounts.Administrator, Access: accounts.Access{AllModels: true}}
	for _, kind := range []string{records.ModelKind, "styles"} {
		list, err := records.AllVisible(t.Context(), db, 0, kind, admin)
		if err != nil || len(list) == 0 {
			t.Fatalf("%d %s: %v", len(list), kind, err)
		}
		for _, e := range list {
			raw, _ := json.Marshal(e)
			w, r := httptest.NewRecorder(), httptest.NewRequest("PUT", "/", bytes.NewReader(raw))
			r.SetPathValue("kind", kind)
			r.SetPathValue("id", e.ID)
			if l.collections.Put(w, r, admin); w.Code != 200 {
				t.Errorf("%s: %s", e.ID, w.Body)
			}
		}
	}
}
