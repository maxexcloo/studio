package store_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestMigrationSplitsComparisonVariantKindFromProvider(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "999", "INSERT INTO accounts(subject,name) VALUES ('local','Studio')"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	pluginsBefore(t, db, "compare", "../plugins/compare/migrations", "010")
	for _, statement := range []string{
		"INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (1,1,'a','p',0)",
		"INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (1,1,'image','m','{}','done',0,0)",
		`INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,job_id) VALUES
			(1,0,'','cloud.image','grok','{}',1),(1,1,'','video','m','{}',NULL)`,
	} {
		if _, err := db.WriteDB.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	pluginsBefore(t, db, "compare", "../plugins/compare/migrations", "")
	rows, err := db.ReadDB.QueryContext(ctx, "SELECT kind,provider,job_id FROM comparison_variants ORDER BY position")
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
	if _, err := db.WriteDB.ExecContext(ctx, "INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request) VALUES (1,2,'','cloud.image','m','{}')"); err == nil {
		t.Fatal("a variant kind with a provider prefix was accepted")
	}
}
