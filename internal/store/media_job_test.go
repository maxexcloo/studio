package store

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestCompletedJobRecordsItsResults(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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
	if _, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "image", Request: []byte("{}")}, results); err != nil {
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
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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
	if _, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")}, results); err != nil {
		t.Fatal(err)
	}
	inUse, err := db.Items.MediaPathInUse(ctx, "up.png")
	if err != nil || inUse {
		t.Fatalf("orphan upscale blob still marked in use: inUse=%v err=%v", inUse, err)
	}
}

// Bulk drafts made before images remembered being one are marked by the account's setting then, and no
// other account's or smaller run's are.
func TestEarlierBulkDraftsAreMarked(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := Open(ctx, databaseBefore(t, "144", `INSERT INTO accounts(id,subject,name) VALUES (1,'a','A'),(2,'b','B')`,
		`INSERT INTO account_preferences VALUES (1,'{"draftBulkMin":10}'),(2,'{"draftBulkMin":0}')`,
		`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at,group_id) VALUES
			(1,1,'image','m','{"n":10}','done',0,0,NULL),(2,1,'image','m','{"n":6}','done',0,0,2),(3,1,'image','m','{"n":4}','done',0,0,2),
			(4,1,'image','m','{"n":4}','done',0,0,NULL),(5,2,'image','m','{"n":10}','done',0,0,NULL)`,
		`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id)
			SELECT id,account_id,'image',id||'.png',1,1,0,'image/png','','',0,id FROM jobs`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for id, want := range map[int64]bool{1: true, 2: true, 3: true, 4: false, 5: false} {
		account := int64(1)
		if id == 5 {
			account = 2
		}
		var got bool
		if err := db.ReadDB.QueryRowContext(ctx, "SELECT draft FROM media WHERE account_id=? AND id=?", account, id).Scan(&got); err != nil || got != want {
			t.Errorf("image %d: draft %v, %v; want %v", id, got, err, want)
		}
	}
}

// Bulk drafts' old "off" goes from saved preferences, leaving the others; since unset means off too, it
// upgrades nothing, and off may be chosen again.
func TestTheOldDraftModeIsForgotten(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, databaseBefore(t, "150", `INSERT INTO accounts(id,subject,name) VALUES (1,'a','A'),(2,'b','B')`,
		`INSERT INTO account_preferences VALUES (1,'{"draftBulkImages":"off","draftBulkMin":10}'),(2,'{"draftBulkImages":"remake"}')`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if prefs, err := db.Settings.Preferences(ctx, 1); err != nil || prefs.DraftBulkImages != nil || prefs.DraftUpgrade() != settings.DraftModeOff || prefs.DraftThreshold() != 10 {
		t.Errorf("off became %+v: %v", prefs, err)
	}
	if prefs, err := db.Settings.Preferences(ctx, 2); err != nil || prefs.DraftBulkImages == nil || *prefs.DraftBulkImages != settings.DraftModeRemake {
		t.Errorf("remake became %+v: %v", prefs, err)
	}
	off, other := settings.DraftModeOff, settings.DraftMode("later")
	if _, err := db.Settings.PatchPreferences(ctx, 2, settings.Preferences{DraftBulkImages: &off}); err != nil {
		t.Errorf("off wasn't saved: %v", err)
	}
	if prefs, err := db.Settings.Preferences(ctx, 2); err != nil || prefs.DraftUpgrade() != settings.DraftModeOff {
		t.Errorf("remake became %+v: %v", prefs, err)
	}
	if _, err := db.Settings.PatchPreferences(ctx, 1, settings.Preferences{DraftBulkImages: &other}); !errors.Is(err, settings.ErrPreferences) {
		t.Errorf("an unknown mode was saved: %v", err)
	}
}

// databaseBefore makes a database migrated only up to the core migration named before, holding
// the given statements.
func databaseBefore(t *testing.T, before string, statements ...string) string {
	t.Helper()
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "studio.sqlite")
	db, err := database.Open(ctx, file, "sqlite", migrationsBefore(t, Schema, before))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range statements {
		if _, err := db.WriteDB.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	return file
}
