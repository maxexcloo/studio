package listing_test

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestSetsExcludesSingleAnimationsAndEdits(t *testing.T) {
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
