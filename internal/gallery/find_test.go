package gallery

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// What a search asks for goes on top of the view it names; what it leaves empty stays as saved.
func TestFilterAddsToItsView(t *testing.T) {
	t.Parallel()
	no, yes := false, true
	raw, err := json.Marshal(listing.GalleryFilter{Kind: "image", Tags: []string{"sea"}, Originals: true, Viewed: &yes, Collection: "coast"})
	if err != nil {
		t.Fatal(err)
	}
	views := []listing.View{{Name: "Shore", Filters: raw}}
	collections := []listing.Collection{{ID: "coast", Name: "Coast"}, {ID: "gums", Name: "Gums"}}
	f, err := Actions{}.Filter(Search{View: "shore", Collection: "GUMS", Zone: time.UTC,
		Filter: listing.GalleryFilter{Kind: "video", Tags: []string{}, Viewed: &no}}, views, collections)
	if err != nil || f.Kind != "video" || !slices.Equal(f.Tags, []string{"sea"}) || !f.Originals || f.Viewed == nil || *f.Viewed || f.Collection != "gums" {
		t.Fatalf("got %+v, %v", f, err)
	}
	for _, test := range []struct {
		name        string
		search      Search
		collections []listing.Collection
		want        error
	}{
		{"an unknown view", Search{View: "Odd"}, collections, NameError{"saved view", "Odd"}},
		{"an unknown collection", Search{Collection: "Odd"}, collections, NameError{"collection", "Odd"}},
		{"a view of a deleted collection", Search{View: "Shore"}, nil, ViewError{"Shore"}},
		{"an odd day", Search{From: "yesterday", Zone: time.UTC}, nil, ErrDay},
		{"an odd kind", Search{Filter: listing.GalleryFilter{Kind: "odd"}}, nil, ErrFilter},
		{"comparisons without Compare", Search{Filter: listing.GalleryFilter{Comparison: "compared"}}, nil, ErrFilter},
	} {
		if _, err := (Actions{}).Filter(test.search, views, test.collections); !errors.Is(err, test.want) {
			t.Errorf("%s: got %v, want %v", test.name, err, test.want)
		}
	}
}

// Everything the routes and tools find and organise by name stays within the account.
func TestFindingByNameStaysWithinTheAccount(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mine, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, account := range []int64{mine.ID, mine.ID, other.ID} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,mime,path,prompt,model,width,height,duration,created_at)
				VALUES (?,'image','',?,'','',64,64,0,?)`, account, string(rune('a'+i)), i+1); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	a := Actions{DB: db, Publish: func(int64, string, any) error { return nil }}

	made, err := a.Collect(ctx, mine.ID, "Coast", []int64{1})
	if err != nil {
		t.Fatal(err)
	}
	if again, err := a.Collect(ctx, mine.ID, "coast", []int64{2}); err != nil || again.ID != made.ID {
		t.Fatalf("collecting into the same name: %+v %v", again, err)
	}
	if _, err := a.FindCollection(ctx, other.ID, "Coast"); !errors.Is(err, NameError{"collection", "Coast"}) {
		t.Errorf("another account's collection: %v", err)
	}
	if _, err := a.Collect(ctx, mine.ID, "Coast", []int64{3}); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("collecting another account's item: %v", err)
	}

	names, err := a.Names(ctx, mine.ID)
	if err != nil {
		t.Fatal(err)
	}
	if d, err := a.Detail(ctx, mine.ID, names, 2, ""); err != nil || !slices.Equal(d.Collections, []string{"Coast"}) || len(d.Characters) != 0 {
		t.Errorf("detail: %+v %v", d, err)
	}
	if _, err := a.Detail(ctx, mine.ID, names, 3, ""); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("another account's item: %v", err)
	}
	if _, err := a.Detail(ctx, mine.ID, names, 2, "odd"); !errors.Is(err, ErrShow) {
		t.Errorf("showing an odd copy: %v", err)
	}
	if _, err := a.Lineage(ctx, mine.ID, 3); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("another account's lineage: %v", err)
	}

	saved, err := a.SaveSearch(ctx, mine.ID, "Shore", Search{Collection: "Coast"})
	if err != nil || saved.Count != 2 {
		t.Fatalf("saving a search: %+v %v", saved, err)
	}
	if again, err := a.SaveSearch(ctx, mine.ID, "shore", Search{Filter: listing.GalleryFilter{Kind: "image"}}); err != nil || again.ID != saved.ID {
		t.Errorf("saving over a view: %+v %v", again, err)
	}
	if _, err := a.SaveSearch(ctx, mine.ID, "Set", Search{Filter: listing.GalleryFilter{Set: 1}}); !errors.Is(err, ErrOpens) {
		t.Errorf("saving what the gallery can't open: %v", err)
	}
	if _, err := a.FindView(ctx, other.ID, "Shore"); !errors.Is(err, NameError{"saved view", "Shore"}) {
		t.Errorf("another account's view: %v", err)
	}
}

func TestListingAndSelect(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	a := Actions{Discarded: func(_ context.Context, _ int64, f *listing.GalleryFilter) error {
		f.IDs, f.Chosen = []int64{7}, true
		return nil
	}}
	for _, test := range []struct {
		name           string
		query          Query
		ids            []int64
		chosen, ranked bool
	}{
		{"one word", Query{Filter: listing.GalleryFilter{Search: "sea"}}, nil, false, false},
		{"several words", Query{Filter: listing.GalleryFilter{Search: "rainy street"}}, nil, false, true},
		{"items by ID keep their order", Query{Filter: listing.GalleryFilter{Search: "rainy street"}, IDs: []int64{3, 1}}, []int64{3, 1}, true, false},
		{"discards", Query{Discards: true}, []int64{7}, true, false},
	} {
		l, err := a.Listing(ctx, 1, test.query)
		if err != nil || l.Empty || !slices.Equal(l.Filter.IDs, test.ids) || l.Filter.Chosen != test.chosen || l.Filter.Ranked != test.ranked {
			t.Errorf("%s: %+v %v", test.name, l, err)
		}
	}
	if _, err := (Actions{}).Select(ctx, 1, Query{Discards: true}, 0, nil); !errors.Is(err, ErrNoDiscards) {
		t.Errorf("discards without Dream: %v", err)
	}
}
