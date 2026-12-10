package store

import (
	"io/fs"
	"os"
	"path"
	"testing"
	"testing/fstest"
)

func TestMigrationSplitsJobKindFromProvider(t *testing.T) {
	ctx := t.Context()
	file := databaseBefore(t, "053",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		`INSERT INTO jobs(id,account_id,kind,model,request,status,progress,created_at,updated_at) VALUES
			(1,1,'image','fixture','{}','done',100,0,0),(2,1,'cloud.video','grok-imagine-video','{}','done',140,0,0),(7,1,'upscale','fixture','{}','done',0,0,0)`,
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,job_id)
			VALUES (1,'video','a.mp4',1,1,0,'video/mp4','','fixture','{}','',0,2)`,
		"INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at) VALUES (1,'prompt','a','grok-imagine-video','cloud.video',0)",
		`INSERT INTO studio_settings(key,value) VALUES ('work','{"dreamImageBackend":"cloud","dreamVideoBackend":"radiance"}')`)
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for id, want := range map[int64][3]any{1: {"image", "radiance", 100}, 2: {"video", "cloud", 100}, 7: {"upscale", "radiance", 0}} {
		var kind, provider string
		var progress int
		if err := db.read.QueryRowContext(ctx, "SELECT kind,provider,progress FROM jobs WHERE id=?", id).Scan(&kind, &provider, &progress); err != nil ||
			kind != want[0] || provider != want[1] || progress != want[2] {
			t.Fatalf("job %d: %s %s %d %v", id, kind, provider, progress, err)
		}
	}
	var linked int64
	if err := db.read.QueryRowContext(ctx, "SELECT job_id FROM media").Scan(&linked); err != nil || linked != 2 {
		t.Fatalf("media lost its job: %d %v", linked, err)
	}
	var kind string
	if err := db.read.QueryRowContext(ctx, "SELECT kind FROM prompt_history").Scan(&kind); err != nil || kind != "video" {
		t.Fatalf("prompt history kind: %s %v", kind, err)
	}
	work, _, err := db.Work(ctx)
	if err != nil || work.DreamImageProvider != ProviderCloud || work.DreamVideoProvider != ProviderRadiance {
		t.Fatalf("work defaults: %+v %v", work, err)
	}
	job, err := db.CreateJobBatch(ctx, []Job{{AccountID: 1, Kind: "image", Model: "fixture", Request: []byte("{}")}}, nil, nil)
	if err != nil || job[0].ID != 8 || job[0].Provider != ProviderRadiance {
		t.Fatalf("a new job: %+v %v", job, err)
	}
	if _, err := db.write.ExecContext(ctx, "INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'cloud.image','x','{}','queued',0,0)"); err == nil {
		t.Fatal("a job kind with a provider prefix was accepted")
	}
}

func TestMigrationSplitsComparisonVariantKindFromProvider(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, databaseBefore(t, "999", "INSERT INTO accounts(subject,name) VALUES ('local','Studio')"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	earlier := fstest.MapFS{}
	files, _ := fs.Glob(os.DirFS("../plugins/compare/migrations"), "*.sql")
	for _, name := range files {
		if name < "010" {
			data, _ := os.ReadFile("../plugins/compare/migrations/" + name)
			earlier[name] = &fstest.MapFile{Data: data}
		}
	}
	if err := db.MigratePlugin(ctx, "compare", earlier); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		"INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (1,1,'a','p',0)",
		"INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (1,1,'image','m','{}','done',0,0)",
		`INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,job_id) VALUES
			(1,0,'','cloud.image','grok','{}',1),(1,1,'','video','m','{}',NULL)`,
	} {
		if _, err := db.write.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	all := fstest.MapFS{}
	for _, name := range files {
		data, _ := os.ReadFile("../plugins/compare/migrations/" + path.Base(name))
		all[name] = &fstest.MapFile{Data: data}
	}
	if err := db.MigratePlugin(ctx, "compare", all); err != nil {
		t.Fatal(err)
	}
	rows, err := db.read.QueryContext(ctx, "SELECT kind,provider,job_id FROM comparison_variants ORDER BY position")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := [][2]string{{"image", "cloud"}, {"video", "radiance"}}
	for i := 0; rows.Next(); i++ {
		var kind, provider string
		var job *int64
		if err := rows.Scan(&kind, &provider, &job); err != nil || kind != want[i][0] || provider != want[i][1] || (i == 0) != (job != nil) {
			t.Fatalf("variant %d: %s %s %v %v", i, kind, provider, job, err)
		}
	}
	if _, err := db.write.ExecContext(ctx, "INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request) VALUES (1,2,'','cloud.image','m','{}')"); err == nil {
		t.Fatal("a variant kind with a provider prefix was accepted")
	}
}
