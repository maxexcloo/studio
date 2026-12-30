package items_test

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestArchiveUnratedTakesOnlyUntouchedResultsAndARatingBringsThemBack(t *testing.T) {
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
	add := func(m items.Media) int64 {
		t.Helper()
		m.AccountID, m.Kind, m.Path, m.MIME = owner.ID, "image", "a.png", "image/png"
		if err := db.Write(ctx, func(tx *sql.Tx) error { return items.Insert(ctx, tx, &m) }); err != nil {
			t.Fatal(err)
		}
		return m.ID
	}
	plain := add(items.Media{})
	star := "star"
	liked := add(items.Media{})
	if _, _, err := db.Items.Rate(ctx, owner.ID, liked, &star); err != nil {
		t.Fatal(err)
	}
	collected := add(items.Media{})
	if _, err := db.Listing.SaveCollection(ctx, owner.ID, listing.Collection{ID: "c", Name: "Kept"}, &[]int64{collected}); err != nil {
		t.Fatal(err)
	}
	pinned := add(items.Media{})
	if _, err := db.Items.AddReference(ctx, owner.ID, pinned); err != nil {
		t.Fatal(err)
	}
	characterPic := add(items.Media{})
	if _, err := db.Characters.SaveCharacter(ctx, owner.ID, characters.Character{Name: "Hero", Face: characterPic}); err != nil {
		t.Fatal(err)
	}
	parent := add(items.Media{})
	add(items.Media{ParentID: &parent, Origin: "dream"})
	add(items.Media{Origin: "dream"})
	add(items.Media{OriginRef: "trail:1"})
	skipped := add(items.Media{})
	reviewed := "reviewed"
	if _, err := db.Items.MarkMedia(ctx, owner.ID, skipped, items.MediaMarks{Review: &reviewed}); err != nil {
		t.Fatal(err)
	}

	before := time.Now().Add(time.Hour).UnixMilli()
	archived, err := db.Items.ArchiveUnrated(ctx, before, 500)
	if err != nil || len(archived[owner.ID]) != 1 || archived[owner.ID][0] != plain {
		t.Fatalf("archived %v, %v; want only %d", archived, err, plain)
	}
	if more, err := db.Items.ArchiveUnrated(ctx, before, 500); err != nil || len(more) != 0 {
		t.Fatalf("a second pass archived %v, %v", more, err)
	}
	listed := func(filter listing.GalleryFilter) map[int64]bool {
		t.Helper()
		items, err := db.Listing.Gallery(ctx, owner.ID, filter, nil, 50)
		if err != nil {
			t.Fatal(err)
		}
		ids := map[int64]bool{}
		for _, m := range items {
			ids[m.ID] = true
		}
		return ids
	}
	if listed(listing.GalleryFilter{})[plain] || !listed(listing.GalleryFilter{Review: "archived"})[plain] {
		t.Fatal("an archived item should list only in Archived")
	}
	if item, _, err := db.Items.Rate(ctx, owner.ID, plain, &star); err != nil || item.Review != "reviewed" || !listed(listing.GalleryFilter{})[plain] {
		t.Fatalf("rating an archived item should bring it back: %+v, %v", item, err)
	}
}
