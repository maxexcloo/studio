package gallery

import (
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Every change tells the account's open pages once, and a refused one changes and tells nothing.
func TestActionsTellPagesOnlyOfChanges(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	account, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, kind := range []string{"image", "video"} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,mime,path,prompt,model,width,height,duration,created_at)
				VALUES (?,?,'',?,'','',64,64,4,1)`, account.ID, kind, kind); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	const image, video, missing = 1, 2, 99
	var told []string
	hub := events.New()
	for _, event := range []events.Kind[items.Media]{items.MediaMarked, items.MediaUpdated, items.MediaVerdict, items.ReferenceSaved} {
		event.Observe(hub, func(int64, items.Media) { told = append(told, event.Name()) })
	}
	for _, event := range []events.Kind[events.IDs]{items.GalleryViewed, items.GalleryUnviewed} {
		event.Observe(hub, func(int64, events.IDs) { told = append(told, event.Name()) })
	}
	listing.CollectionSaved.Observe(hub, func(int64, listing.Collection) { told = append(told, listing.CollectionSaved.Name()) })
	listing.ViewSaved.Observe(hub, func(int64, listing.View) { told = append(told, listing.ViewSaved.Name()) })
	a := Actions{DB: db, Publish: hub.Publish}

	text := func(s string) *string { return &s }
	yes := true
	for _, test := range []struct {
		name string
		act  func() error
		want error
		told string
	}{
		{"rate", func() error { _, _, err := a.Rate(ctx, account, image, text("star")); return err }, nil, "media.verdict"},
		{"rate oddly", func() error { _, _, err := a.Rate(ctx, account, image, text("like")); return err }, ErrVerdict, ""},
		{"rate nothing", func() error { _, _, err := a.Rate(ctx, account, missing, text("star")); return err }, sql.ErrNoRows, ""},
		{"edit", func() error { _, err := a.Edit(ctx, account.ID, image, text("Gum"), nil); return err }, nil, "media.updated"},
		{"edit nothing", func() error { _, err := a.Edit(ctx, account.ID, image, nil, nil); return err }, items.ErrDetails, ""},
		{"mark", func() error {
			_, err := a.Mark(ctx, account.ID, image, items.MediaMarks{Viewed: &yes})
			return err
		}, nil, "media.marked"},
		{"archive by marking", func() error {
			_, err := a.Mark(ctx, account.ID, image, items.MediaMarks{Review: text("archived")})
			return err
		}, ErrReview, ""},
		{"report", func() error { _, err := a.Report(ctx, account.ID, image, " Hands "); return err }, nil, "media.marked"},
		{"report nothing", func() error { _, err := a.Report(ctx, account.ID, image, " "); return err }, items.ErrIssue, ""},
		{"reference", func() error { _, err := a.AddReference(ctx, account.ID, image); return err }, nil, "reference.saved"},
		{"reference a video", func() error { _, err := a.AddReference(ctx, account.ID, video); return err }, ErrNotImage, ""},
		{"edit an image as video", func() error { _, err := a.EditVideo(ctx, account.ID, image, "loop"); return err }, ErrNotVideo, ""},
		{"edit a video oddly", func() error { _, err := a.EditVideo(ctx, account.ID, video, "odd"); return err }, ErrEdit, ""},
		{"collect", func() error {
			_, err := a.SaveCollection(ctx, account.ID, "", " Coast ", &[]int64{image})
			return err
		}, nil, "gallery.collection.saved"},
		{"collect under a long name", func() error {
			_, err := a.SaveCollection(ctx, account.ID, "", strings.Repeat("a", MaxCollectionName+1), nil)
			return err
		}, ErrCollection, ""},
		{"save a view", func() error {
			_, err := a.SaveView(ctx, account.ID, "", "Clips", listing.GalleryFilter{Kind: "video"})
			return err
		}, nil, "gallery.view.saved"},
		{"save a comparison view without Compare", func() error {
			_, err := a.SaveView(ctx, account.ID, "", "Sides", listing.GalleryFilter{Comparison: "compared"})
			return err
		}, ErrView, ""},
		{"list discards without Dream", func() error { return a.Resolve(ctx, account.ID, &listing.GalleryFilter{}, true) }, ErrNoDiscards, ""},
		{"find alike without a model", func() error {
			_, err := a.Alike(ctx, account.ID, &listing.GalleryFilter{}, []int64{image}, "")
			return err
		}, ErrNoSimilar, ""},
	} {
		told = nil
		if err := test.act(); !errors.Is(err, test.want) {
			t.Errorf("%s: got %v, want %v", test.name, err, test.want)
		}
		if got := strings.Join(told, " "); got != test.told {
			t.Errorf("%s told pages %q, want %q", test.name, got, test.told)
		}
	}

	// One item's failure stands beside the others' results.
	told = nil
	changed, err := a.Bulk(ctx, account, []int64{video, missing}, "star")
	if want := []Changed{{ID: video, Was: "neutral"}, {ID: missing, Error: "Item not found"}}; err != nil || !slices.Equal(changed, want) {
		t.Fatalf("bulk like: %+v %v", changed, err)
	}
	changed, err = a.Bulk(ctx, account, []int64{image, missing}, "unviewed")
	if want := []Changed{{ID: image}, {ID: missing, Error: "Item not found"}}; err != nil || !slices.Equal(changed, want) {
		t.Fatalf("bulk unviewed: %+v %v", changed, err)
	}
	if want := []string{"media.verdict", "gallery.unviewed"}; !slices.Equal(told, want) {
		t.Fatalf("bulk told pages %q, want %q", told, want)
	}
}

func TestPageAndMatching(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	account, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 5 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,mime,path,prompt,model,width,height,duration,created_at)
				VALUES (?,'image','',?,'','',64,64,0,?)`, account.ID, string(rune('a'+i)), i+1); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	a := Actions{DB: db}
	for _, sort := range []string{"newest", "starred"} {
		var ids []int64
		cursor := ""
		for {
			items, next, err := a.Page(ctx, account.ID, listing.GalleryFilter{Sort: sort}, cursor, 2)
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range items {
				ids = append(ids, item.ID)
			}
			if cursor = next; cursor == "" {
				break
			}
		}
		if want := []int64{5, 4, 3, 2, 1}; !slices.Equal(ids, want) {
			t.Errorf("%s pages: got %v, want %v", sort, ids, want)
		}
	}
	if _, _, err := a.Page(ctx, account.ID, listing.GalleryFilter{}, "junk", 2); !errors.Is(err, ErrCursor) {
		t.Errorf("a bad cursor: %v", err)
	}
	ids, err := a.Matching(ctx, account.ID, listing.GalleryFilter{}, 4, []int64{2})
	if slices.Sort(ids); err != nil || !slices.Equal(ids, []int64{1, 3, 4}) {
		t.Errorf("matching up to 4 but 2: %v %v", ids, err)
	}
}
