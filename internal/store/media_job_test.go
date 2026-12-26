package store

import (
	"database/sql"
	"io/fs"
	"path"
	"path/filepath"
	"testing"
	"testing/fstest"
)

func TestCompletedJobRecordsItsResults(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	var job int64
	if err := db.write.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,started_at)
		VALUES (?,'image','fixture','{}','running',1000,1000,2000) RETURNING id`, a.ID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	results := []Media{{Kind: "image", Path: "a.png", MIME: "image/png"}}
	if _, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "image", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	timing, err := db.MediaTiming(ctx, a.ID, results[0].ID)
	if err != nil || timing == nil || timing.QueuedAt != 1000 || *timing.StartedAt != 2000 {
		t.Fatalf("a result's timing does not come from its job: %+v %v", timing, err)
	}
	listed, err := db.Gallery(ctx, a.ID, GalleryFilter{Kind: "image"}, nil, 1)
	if err != nil || len(listed) != 1 || listed[0].RunTime <= 0 {
		t.Fatalf("a listed result does not carry its job's run time: %+v %v", listed, err)
	}
}

func TestUpscaleOfRetiredParentDropsOrphanCopy(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	parent := Media{AccountID: a.ID, Kind: "image", Path: "orig.png", MIME: "image/png"}
	if err := db.Write(ctx, func(tx *sql.Tx) error { return insertMedia(ctx, tx, &parent) }); err != nil {
		t.Fatal(err)
	}
	var job int64
	if err := db.write.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,parent_id,status,created_at,updated_at,started_at)
		VALUES (?,'upscale','up','{}',?,'running',1000,1000,2000) RETURNING id`, a.ID, parent.ID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	if _, err := db.RetireMedia(ctx, a.ID, parent.ID); err != nil {
		t.Fatal(err)
	}
	results := []Media{{Kind: "image", Path: "up.png", MIME: "image/png"}}
	if _, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	inUse, err := db.MediaPathInUse(ctx, "up.png")
	if err != nil || inUse {
		t.Fatalf("orphan upscale blob still marked in use: inUse=%v err=%v", inUse, err)
	}
}

// databaseBefore makes a database migrated only up to the core migration named before, holding
// the given statements.
func databaseBefore(t *testing.T, before string, statements ...string) string {
	t.Helper()
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "studio.sqlite")
	earlier := fstest.MapFS{}
	core, _ := fs.Glob(migrations, "migrations/*.sql")
	for _, name := range core {
		if path.Base(name) < before {
			data, _ := fs.ReadFile(migrations, name)
			earlier[name] = &fstest.MapFile{Data: data}
		}
	}
	raw, err := sql.Open("sqlite", file)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	tx, err := raw.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, "CREATE TABLE schema_migrations (scope TEXT NOT NULL, name TEXT NOT NULL, applied_at INTEGER NOT NULL, PRIMARY KEY (scope, name))"); err != nil {
		t.Fatal(err)
	}
	if err := applyMigrations(ctx, tx, "", earlier, "migrations/*.sql"); err != nil {
		t.Fatal(err)
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return file
}
