package dream

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/migrations"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Making room for saved cards rebuilds the cards' table, which keeps every card, its jobs and its
// parent, and never reuses a deleted card's number.
func TestSavedCardsMigrationKeepsCardsAndTheirJobs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	exec := func(query string, args ...any) error {
		return db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, query, args...)
			return err
		})
	}
	if err := exec("CREATE TABLE taste_ratings(id INTEGER PRIMARY KEY); CREATE TABLE taste_profiles(account_id INTEGER PRIMARY KEY,value TEXT)"); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", testsqlite.MigrationsBefore(t, migrations.Files, "175")); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	const card = `INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,parent_card) VALUES (?,?,'single','image','decided','fixture','fixture',0,?,?)`
	for _, step := range []struct {
		query string
		args  []any
	}{
		{card, []any{1, a.ID, "love", nil}},
		{card, []any{2, a.ID, "taste", 1}},
		{card, []any{9, a.ID, "taste", nil}},
		{"DELETE FROM dream_cards WHERE id=9", nil},
		{"INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (1,?,'image','m','{}','done',0,0)", []any{a.ID}},
		{"INSERT INTO dream_jobs(card_id,job_id) VALUES (2,1)", nil},
	} {
		if err := exec(step.query, step.args...); err != nil {
			t.Fatal(step.query, err)
		}
	}
	if err := exec(card, 10, a.ID, "saved", nil); err == nil {
		t.Fatal("saved cards should need the migration")
	}
	if err := db.MigratePlugin(ctx, "dream", migrations.Files); err != nil {
		t.Fatal(err)
	}
	var cards, jobs, parent, saved int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT (SELECT count(*) FROM dream_cards),(SELECT count(*) FROM dream_jobs WHERE card_id=2),(SELECT parent_card FROM dream_cards WHERE id=2)").Scan(&cards, &jobs, &parent); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
			VALUES (?,'single','image','pending','','',0,'saved') RETURNING id`, a.ID).Scan(&saved)
	}); err != nil {
		t.Fatal(err)
	}
	if cards != 2 || jobs != 1 || parent != 1 || saved != 10 {
		t.Fatalf("kept %d cards, %d jobs, parent %d; the next card is %d", cards, jobs, parent, saved)
	}
}
