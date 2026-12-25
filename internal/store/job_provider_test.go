package store

import (
	"io/fs"
	"os"
	"path"
	"testing"
	"testing/fstest"
)

func TestMigrationSplitsComparisonVariantKindFromProvider(t *testing.T) {
	t.Parallel()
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
