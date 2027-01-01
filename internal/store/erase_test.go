package store_test

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/database"
)

// shared are the tables that aren't one account's, so stay when an account is deleted.
var shared = []string{
	"account_defaults", "account_groups", "accounts", "benchmark_runs", "benchmarks", "deleted_accounts", "library_lora_updates", "library_names",
	"library_normalised", "library_seeded", "library_style_seeds", "lora_fits", "mcp_upload_claims", "media_garbage",
	"model_capabilities", "model_samples", "queue_hold", "restricted_models", "schema_migrations", "service_holds",
	"studio_settings", "taste_jobs_read",
}

// byHand are the tables EraseAccount names, as they don't refer to accounts.
var byHand = []string{"library_item_versions", "library_items", "media_revisions"}

// A new table goes with the account it belongs to, or is added to shared.
func TestEveryTableIsErasedOrShared(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	sets := migrationSets(t)
	for _, scope := range scopes(sets) {
		if err := db.MigratePlugin(ctx, scope, os.DirFS(sets[scope])); err != nil {
			t.Fatal(err)
		}
	}
	var kept []string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH RECURSIVE refs AS (
				SELECT t.name child,f."table" parent FROM pragma_table_list t, pragma_foreign_key_list(t.name) f
				WHERE t.schema='main' AND t.type='table' AND f.on_delete='CASCADE'),
			erased(name) AS (SELECT child FROM refs WHERE parent='accounts' UNION SELECT child FROM refs JOIN erased ON parent=name)
			SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%'
				AND name NOT IN erased ORDER BY name`)
		if err != nil {
			return err
		}
		kept, err = database.Collect(rows, func(rows *sql.Rows) (name string, err error) { return name, rows.Scan(&name) })
		return err
	}); err != nil {
		t.Fatal(err)
	}
	want := slices.Sorted(slices.Values(slices.Concat(shared, byHand)))
	if !slices.Equal(kept, want) {
		t.Errorf("tables deleting an account leaves:\n%v\nwant:\n%v", kept, want)
	}
}

// Nothing erases an account that wasn't deleted through accounts.DeleteAccount, whatever its row says.
func TestOnlyANewlyDeletedAccountIsErased(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	admin, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	earlier, err := db.Accounts.SignIn(ctx, "earlier", "Earlier", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.WriteDB.ExecContext(ctx, "UPDATE accounts SET deleted=1,disabled=1 WHERE id=?", earlier.ID); err != nil {
		t.Fatal(err)
	}
	if found, err := db.Accounts.ErasingAccounts(ctx); err != nil || len(found) != 0 {
		t.Errorf("an account deleted earlier is being erased: %v %v", found, err)
	}
	if err := db.Accounts.DeleteAccount(ctx, admin.ID, earlier.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("an account deleted earlier was deleted again: %v", err)
	}
	for _, id := range []int64{admin.ID, earlier.ID} {
		if err := db.EraseAccount(ctx, id); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("erased account %d: %v", id, err)
		}
		if _, err := db.EraseGalleryBatch(ctx, id, 10); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("erased account %d's gallery: %v", id, err)
		}
	}
}
