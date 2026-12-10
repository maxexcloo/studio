package store

import (
	"path/filepath"
	"testing"
	"time"
)

func TestUsageCountsStarredAndMarkedOutputs(t *testing.T) {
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
	now := time.Now().UnixMilli()
	var job int64
	if err := db.write.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
		VALUES (?,'image','fixture','{}','running',?,?) RETURNING id`, a.ID, now, now).Scan(&job); err != nil {
		t.Fatal(err)
	}
	results := []Media{{Kind: "image", Path: "a.png", MIME: "image/png", Params: []byte("{}")},
		{Kind: "image", Path: "b.png", MIME: "image/png", Params: []byte("{}")},
		{Kind: "image", Path: "c.png", MIME: "image/png", Params: []byte("{}")}}
	if _, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "image", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	for id, verdict := range map[int64]string{results[0].ID: "star", results[1].ID: "hide"} {
		if _, err := db.write.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", verdict, id); err != nil {
			t.Fatal(err)
		}
	}
	usage, err := db.Usage(ctx, a.ID, 30)
	if err != nil || len(usage) != 1 || usage[0].Outputs != 3 || usage[0].Starred != 1 || usage[0].Marked != 2 {
		t.Fatalf("usage miscounts liked and rated outputs: %+v %v", usage, err)
	}
}
