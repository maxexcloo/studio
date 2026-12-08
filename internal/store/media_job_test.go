package store

import (
	"database/sql"
	"io/fs"
	"path"
	"path/filepath"
	"slices"
	"testing"
	"testing/fstest"
)

func TestCompletedJobRecordsItsResults(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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
	results := []Media{{Kind: "image", Path: "a.png", MIME: "image/png", Params: []byte("{}")}}
	if _, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "image", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	timing, err := db.MediaTiming(ctx, a.ID, results[0].ID)
	if err != nil || timing == nil || timing.QueuedAt != 1000 || *timing.StartedAt != 2000 {
		t.Fatalf("a result's timing does not come from its job: %+v %v", timing, err)
	}
}

func TestMigrationLinksMediaToTheJobsThatMadeThem(t *testing.T) {
	ctx := t.Context()
	file := databaseBefore(t, "038",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
			VALUES (1,'image','a.png',1,1,0,'image/png','','fixture','{}','',0),(1,'image','b.png',1,1,0,'image/png','','fixture','{}','',0)`,
		"INSERT INTO jobs(account_id,kind,model,request,status,result_ids,created_at,updated_at) VALUES (1,'image','fixture','{}','done','[1]',0,0)")
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var jobs []sql.NullInt64
	rows, err := db.read.QueryContext(ctx, "SELECT job_id FROM media ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var job sql.NullInt64
		if err := rows.Scan(&job); err != nil {
			t.Fatal(err)
		}
		jobs = append(jobs, job)
	}
	if !slices.Equal(jobs, []sql.NullInt64{{Int64: 1, Valid: true}, {}}) {
		t.Fatalf("media were not linked to the job that made them: %v", jobs)
	}
}

func TestMigrationDropsResultIDsAndKeepsResults(t *testing.T) {
	ctx := t.Context()
	file := databaseBefore(t, "050",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,job_id)
			VALUES (1,'image','a.png',1,1,0,'image/png','','fixture','{}','',0,NULL),(1,'image','b.png',1,1,0,'image/png','','fixture','{}','',0,NULL)`,
		"INSERT INTO jobs(account_id,kind,model,request,status,result_ids,created_at,updated_at) VALUES (1,'image','fixture','{}','done','[2,1]',0,0)")
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	job, err := db.Job(ctx, 1, 1)
	if err != nil || !slices.Equal(job.ResultIDs, []int64{1, 2}) {
		t.Fatalf("a job's results do not come from its media: %+v %v", job, err)
	}
	if _, err := db.read.ExecContext(ctx, "SELECT result_ids FROM jobs"); err == nil {
		t.Fatal("jobs still has result_ids")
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
	if err := applyMigrations(ctx, tx, "", earlier, "migrations/*.sql", 0); err != nil {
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
