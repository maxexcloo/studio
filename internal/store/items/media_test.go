package items_test

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestReingestingRetiredMediaCreatesFreshRecord(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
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

func selectionStore(t *testing.T) (*store.Store, int64) {
	t.Helper()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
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

func addPicture(t *testing.T, db *store.Store, m items.Media) int64 {
	t.Helper()
	m.Kind, m.Path, m.MIME = "image", "a.png", "image/png"
	if err := db.Write(t.Context(), func(tx *sql.Tx) error { return items.Insert(t.Context(), tx, &m) }); err != nil {
		t.Fatal(err)
	}
	return m.ID
}
