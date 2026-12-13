package store

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
)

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
