package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestDerivedListsTheAccountsResultsThatTookAnItemAsAReference(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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
		job, err := insertJob(ctx, tx, Job{AccountID: owner.ID, Kind: "image", Model: "m", Request: json.RawMessage("{}"),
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

func TestSetsExcludesSingleAnimationsAndEdits(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	addSet := func(kind, action, originRef string, count int) int64 {
		t.Helper()
		var setID int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			var err error
			if originRef != "" {
				setID, err = items.NamedSet(ctx, tx, owner.ID, "composer", originRef, 1)
			} else {
				setID, err = items.NewSet(ctx, tx, owner.ID, "composer", false)
			}
			if err != nil {
				return err
			}
			for range count {
				item := items.Media{AccountID: owner.ID, Kind: kind, Path: "a.png", MIME: "image/png", Action: action, Origin: "composer", OriginRef: originRef, SetID: &setID}
				if err := items.Insert(ctx, tx, &item); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return setID
	}
	plain := addSet("image", "", "", 1)
	singleEdit := addSet("image", "edit", "", 1)
	multiEdit := addSet("image", "edit", "", 2)
	singleAnim := addSet("video", "animate", "", 1)
	multiAnim := addSet("video", "animate", "", 2)
	singleTrail := addSet("image", "edit", "trail:1", 1)

	got, err := db.Listing.Sets(ctx, owner.ID, listing.GalleryFilter{}, 0, 20)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[int64]bool{}
	for _, s := range got {
		ids[s.ID] = true
	}
	if !ids[plain] || !ids[multiEdit] || !ids[multiAnim] {
		t.Fatalf("missing expected runs: %+v", ids)
	}
	if ids[singleEdit] || ids[singleAnim] {
		t.Fatalf("single edit/animate should not count as a run: %+v", ids)
	}
	trails, err := db.Listing.Sets(ctx, owner.ID, listing.GalleryFilter{OriginRefPrefix: "trail:"}, 0, 20)
	if err != nil || len(trails) != 1 || trails[0].ID != singleTrail {
		t.Fatalf("trails should keep single-item sets: %+v %v", trails, err)
	}
	// A run counts what the gallery lists, so a disliked item leaves the count.
	var disliked int64
	if err := db.ReadDB.QueryRowContext(ctx, "SELECT id FROM media WHERE set_id = ? LIMIT 1", multiEdit).Scan(&disliked); err != nil {
		t.Fatal(err)
	}
	hide := "hide"
	if _, _, err := db.Items.Rate(ctx, owner.ID, disliked, &hide); err != nil {
		t.Fatal(err)
	}
	got, err = db.Listing.Sets(ctx, owner.ID, listing.GalleryFilter{Kind: "image"}, 0, 20)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range got {
		if want := map[int64]int{plain: 1, multiEdit: 1}[s.ID]; s.Members != want {
			t.Fatalf("run %d counts %d items, want %d", s.ID, s.Members, want)
		}
	}
}

func TestRetiredMediaStaysOutOfStatsJobsAndEdits(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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
		job, err := insertJob(ctx, tx, Job{AccountID: owner.ID, Kind: "image", Model: "m", Request: json.RawMessage("{}")}, false)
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
	stats, err := db.OwnerStats(ctx, owner.ID)
	if err != nil || len(stats) != 1 || stats[0].Bytes != 0 {
		t.Fatalf("retired media should not count toward storage bytes: %+v %v", stats, err)
	}
	job, err := db.Job(ctx, owner.ID, jobID)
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

func TestReingestingRetiredMediaCreatesFreshRecord(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	first := items.Media{AccountID: owner.ID, Kind: "image", Path: "a.png", MIME: "image/png"}
	created, err := db.Items.IngestMedia(ctx, "src:1", &first)
	if err != nil || !created {
		t.Fatalf("first ingest: created=%v err=%v", created, err)
	}
	if _, err := db.Items.RetireMedia(ctx, owner.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	second := items.Media{AccountID: owner.ID, Kind: "image", Path: "b.png", MIME: "image/png"}
	created, err = db.Items.IngestMedia(ctx, "src:1", &second)
	if err != nil || !created || second.ID == first.ID || second.Path != "b.png" {
		t.Fatalf("re-ingest after retire: created=%v id=%d (first=%d) path=%q err=%v", created, second.ID, first.ID, second.Path, err)
	}
	ingested, err := db.Items.IngestedMedia(ctx, owner.ID, []string{"src:1"})
	if err != nil || ingested["src:1"] != second.ID {
		t.Fatalf("IngestedMedia = %+v %v", ingested, err)
	}
}

func TestRatingManyAnswersWhatUndoGivesBack(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner := selectionStore(t)
	verdicts := []string{"star", "hide", "neutral"}
	had := map[int64]string{}
	for i := range 300 {
		id := addPicture(t, db, items.Media{AccountID: owner})
		had[id] = verdicts[i%3]
		if _, _, err := db.Items.Rate(ctx, owner, id, &verdicts[i%3]); err != nil {
			t.Fatal(err)
		}
	}
	hide := "hide"
	undo := map[int64]string{}
	for id := range had {
		_, was, err := db.Items.Rate(ctx, owner, id, &hide)
		if err != nil {
			t.Fatal(err)
		}
		undo[id] = was
	}
	for id, was := range undo {
		if item, _, err := db.Items.Rate(ctx, owner, id, &was); err != nil || item.Verdict != had[id] {
			t.Fatalf("undo left %q on an item that had %q: %v", item.Verdict, had[id], err)
		}
	}
}

func TestAnUpscaledCopyStandsForItsItem(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner := selectionStore(t)
	item := addPicture(t, db, items.Media{AccountID: owner})
	copied := addPicture(t, db, items.Media{AccountID: owner, ParentID: &item, Action: "upscale", Hidden: true})
	other := addPicture(t, db, items.Media{AccountID: owner})
	discard := addPicture(t, db, items.Media{AccountID: owner, Hidden: true})

	got, err := db.Items.VisibleMedia(ctx, owner, []int64{other, copied, item})
	if err != nil || len(got) != 2 || got[0].ID != other || got[1].ID != item {
		t.Fatalf("selected %+v: %v", got, err)
	}
	if _, err := db.Items.VisibleMedia(ctx, owner, []int64{item, discard}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("a hidden item was selected: %v", err)
	}
	if c, err := db.Listing.SaveCollection(ctx, owner, listing.Collection{ID: "c", Name: "Kept"}, &[]int64{copied}); err != nil || c.Count != 1 {
		t.Fatalf("saved %+v: %v", c, err)
	}
	if c, err := db.Listing.ChangeCollectionMedia(ctx, owner, "c", []int64{copied, item, other}, true); err != nil || c.Count != 2 {
		t.Fatalf("collected %+v: %v", c, err)
	}
	if held, err := db.Listing.CollectionsHolding(ctx, owner, []int64{copied, item, other}); err != nil || len(held) != 1 {
		t.Fatalf("the copy's collections: %v, %v", held, err)
	}
	if c, err := db.Listing.ChangeCollectionMedia(ctx, owner, "c", []int64{copied}, false); err != nil || c.Count != 1 {
		t.Fatalf("taken out %+v: %v", c, err)
	}
}

func selectionStore(t *testing.T) (*Store, int64) {
	t.Helper()
	db, err := openTest(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	owner, err := db.Accounts.SignIn(t.Context(), "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, owner.ID
}

func addPicture(t *testing.T, db *Store, m items.Media) int64 {
	t.Helper()
	m.Kind, m.Path, m.MIME = "image", "a.png", "image/png"
	if err := db.Write(t.Context(), func(tx *sql.Tx) error { return items.Insert(t.Context(), tx, &m) }); err != nil {
		t.Fatal(err)
	}
	return m.ID
}
