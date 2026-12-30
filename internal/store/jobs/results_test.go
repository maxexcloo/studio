package jobs_test

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestCompletedJobRecordsItsResults(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	var job int64
	if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,started_at)
		VALUES (?,'image','fixture','{}','running',1000,1000,2000) RETURNING id`, a.ID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	results := []items.Media{{Kind: "image", Path: "a.png", MIME: "image/png"}}
	if _, err := db.Jobs.CompleteJob(ctx, jobs.Job{ID: job, AccountID: a.ID, Kind: "image", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	timing, err := db.Items.MediaTiming(ctx, a.ID, results[0].ID)
	if err != nil || timing == nil || timing.QueuedAt != 1000 || *timing.StartedAt != 2000 {
		t.Fatalf("a result's timing does not come from its job: %+v %v", timing, err)
	}
	listed, err := db.Listing.Gallery(ctx, a.ID, listing.GalleryFilter{Kind: "image"}, nil, 1)
	if err != nil || len(listed) != 1 || listed[0].RunTime <= 0 {
		t.Fatalf("a listed result does not carry its job's run time: %+v %v", listed, err)
	}
	// A result's event comes before its job's, so it names the job itself.
	for _, m := range []items.Media{results[0], listed[0]} {
		if m.JobID == nil || *m.JobID != job {
			t.Fatalf("a result does not name its job: %+v", m)
		}
	}
}

func TestUpscaleOfRetiredParentDropsOrphanCopy(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	parent := items.Media{AccountID: a.ID, Kind: "image", Path: "orig.png", MIME: "image/png"}
	if err := db.Write(ctx, func(tx *sql.Tx) error { return items.Insert(ctx, tx, &parent) }); err != nil {
		t.Fatal(err)
	}
	var job int64
	if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,parent_id,status,created_at,updated_at,started_at)
		VALUES (?,'upscale','up','{}',?,'running',1000,1000,2000) RETURNING id`, a.ID, parent.ID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Items.RetireMedia(ctx, a.ID, parent.ID); err != nil {
		t.Fatal(err)
	}
	results := []items.Media{{Kind: "image", Path: "up.png", MIME: "image/png"}}
	if _, err := db.Jobs.CompleteJob(ctx, jobs.Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	inUse, err := db.Items.MediaPathInUse(ctx, "up.png")
	if err != nil || inUse {
		t.Fatalf("orphan upscale blob still marked in use: inUse=%v err=%v", inUse, err)
	}
}

func TestDerivedListsTheAccountsResultsThatTookAnItemAsAReference(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.Accounts.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	add := func(account int64, refs []int64, parent *int64) int64 {
		t.Helper()
		item := items.Media{AccountID: account, Kind: "image", Path: "a.png", MIME: "image/png", ParentID: parent}
		for _, id := range refs {
			item.Settings.References = append(item.Settings.References, provenance.Reference{ID: id, Role: "reference"})
		}
		if err := db.Write(ctx, func(tx *sql.Tx) error { return items.Insert(ctx, tx, &item) }); err != nil {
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
		job, err := jobs.InsertJob(ctx, tx, jobs.Job{AccountID: owner.ID, Kind: "image", Model: "m", Request: json.RawMessage("{}"),
			References: []provenance.Reference{{ID: source, Role: "reference"}}}, false)
		if err == nil {
			_, err = tx.ExecContext(ctx, "UPDATE media SET job_id = ? WHERE id = ?", job.ID, made)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	got, err := db.Items.Derived(ctx, owner.ID, source)
	if err != nil || len(got) != 2 || got[0].ID != derived || got[1].ID != made {
		t.Fatalf("derived results of %d: %+v %v", source, got, err)
	}
}

func TestRetiredMediaStaysOutOfStatsJobsAndEdits(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	var jobID, itemID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		job, err := jobs.InsertJob(ctx, tx, jobs.Job{AccountID: owner.ID, Kind: "image", Model: "m", Request: json.RawMessage("{}")}, false)
		if err != nil {
			return err
		}
		jobID = job.ID
		item := items.Media{AccountID: owner.ID, Kind: "image", Path: "discard.png", MIME: "image/png"}
		if err := items.Insert(ctx, tx, &item); err != nil {
			return err
		}
		itemID = item.ID
		if _, err = tx.ExecContext(ctx, "UPDATE media SET job_id = ?, bytes = 4096 WHERE id = ?", jobID, itemID); err != nil {
			return err
		}
		unmeasured := items.Media{AccountID: owner.ID, Kind: "image", Path: "discard2.png", MIME: "image/png"}
		if err := items.Insert(ctx, tx, &unmeasured); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE media SET deleted_at = 1 WHERE id = ?", unmeasured.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Items.RetireMedia(ctx, owner.ID, itemID); err != nil {
		t.Fatal(err)
	}
	stats, err := db.Statistics.OwnerStats(ctx, owner.ID)
	if err != nil || len(stats) != 1 || stats[0].Bytes != 0 {
		t.Fatalf("retired media should not count toward storage bytes: %+v %v", stats, err)
	}
	job, err := db.Jobs.Job(ctx, owner.ID, jobID)
	if err != nil || len(job.Results) != 0 {
		t.Fatalf("retired media should leave its job's results: %+v %v", job.Results, err)
	}
	if unmeasured, err := db.Items.UnmeasuredMedia(ctx, 10); err != nil || len(unmeasured) != 0 {
		t.Fatalf("UnmeasuredMedia returned retired rows: %+v %v", unmeasured, err)
	}
	if unsized, err := db.Items.UnsizedMedia(ctx, 0, 10); err != nil || len(unsized) != 0 {
		t.Fatalf("UnsizedMedia returned retired rows: %+v %v", unsized, err)
	}
	title := "edited"
	if _, err := db.Items.EditMedia(ctx, owner.ID, itemID, &title, nil); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("EditMedia on retired row: %v", err)
	}
	verdict := "star"
	if _, _, err := db.Items.Rate(ctx, owner.ID, itemID, &verdict); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("Verdict on retired row: %v", err)
	}
}
