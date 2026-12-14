package store

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
)

// Items a trash still held when Studio last ran are deleted on open, with what refers to them, and
// their files queued for removal.
func TestOpenDeletesMediaMarkedDeleted(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "studio.sqlite")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	owner, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	var binned int64
	if err := db.write.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,deleted_at)
		VALUES (?,'image','binned.png',64,64,0,'image/png','','m',0,1) RETURNING id`, owner.ID).Scan(&binned); err != nil {
		t.Fatal(err)
	}
	if _, err := db.write.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous) VALUES (?,'neutral')", binned); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if db, err = Open(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var media, verdicts, garbage int
	if err := db.read.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM media), (SELECT count(*) FROM media_verdicts),
		(SELECT count(*) FROM media_garbage WHERE path = 'binned.png')`).Scan(&media, &verdicts, &garbage); err != nil {
		t.Fatal(err)
	}
	if media != 0 || verdicts != 0 || garbage != 1 {
		t.Fatalf("after open: %d media, %d verdicts, %d queued files", media, verdicts, garbage)
	}
}

func TestDerivedListsTheAccountsResultsThatTookAnItemAsAReference(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	add := func(account int64, refs []int64, parent *int64) int64 {
		t.Helper()
		item := Media{AccountID: account, Kind: "image", Path: "a.png", MIME: "image/png", ParentID: parent}
		for _, id := range refs {
			item.Settings.References = append(item.Settings.References, Reference{id, "reference"})
		}
		if err := db.Write(ctx, func(tx *sql.Tx) error { return insertMedia(ctx, tx, &item) }); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	source := add(owner.ID, nil, nil)
	refs := []int64{7, source}
	derived := add(owner.ID, refs, nil)
	add(owner.ID, refs, &source) // an edit of it, so one of its versions
	add(other.ID, refs, nil)     // another account's
	add(owner.ID, []int64{7}, nil)
	// A job's result is found through the job's references.
	made := add(owner.ID, nil, nil)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		job, err := insertJob(ctx, tx, Job{AccountID: owner.ID, Kind: "image", Model: "m", Request: json.RawMessage("{}"),
			References: []Reference{{source, "reference"}}}, false)
		if err == nil {
			_, err = tx.ExecContext(ctx, "UPDATE media SET job_id = ? WHERE id = ?", job.ID, made)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	got, err := db.Derived(ctx, owner.ID, source)
	if err != nil || len(got) != 2 || got[0].ID != derived || got[1].ID != made {
		t.Fatalf("derived results of %d: %+v %v", source, got, err)
	}
}
