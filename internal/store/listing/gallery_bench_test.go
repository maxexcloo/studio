package listing_test

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// galleryBench fills a gallery like a busy Dream account's: n items over a year, most of them
// Dream's hidden passes, a few deleted, uploaded or archived, some liked, half of the rest pending review.
func galleryBench(b testing.TB, n int) (*store.Store, int64) {
	ctx := b.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(b.TempDir(), "studio.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { db.Close() })
	account, err := db.Accounts.Account(ctx, "bench", "Bench")
	if err != nil {
		b.Fatal(err)
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	err = db.Write(ctx, func(tx *sql.Tx) error {
		insert, err := tx.PrepareContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,hidden,review,deleted_at,verdict,viewed_at)
			VALUES (?,?,?,1024,1024,0,'image/png',?,?,?,?,?,?,?,?,?)`)
		if err != nil {
			return err
		}
		for i := range n {
			kind, origin, hidden, review, verdict, prompt := "image", "composer", 0, "reviewed", "neutral", "a gum tree"
			var deleted, viewed any
			switch {
			case i%10 < 7:
				origin, hidden = "dream", 1
			case i%10 == 7:
				origin = "dream"
			case i%40 == 8:
				deleted = start
			case i%20 == 9:
				origin = "upload"
			// Imported items list apart from the default gallery.
			case i%40 == 18:
				origin, prompt = "reddit", ""
			case i%40 == 38:
				origin = "civitai"
			}
			if i%2 == 0 {
				review = "pending"
			}
			if i%40 == 19 || i%40 == 9 {
				review = "archived"
			}
			if i%4 == 3 {
				verdict = "star"
			} else if i%80 == 28 {
				verdict = "hide"
			}
			if i%3 == 0 {
				viewed = start
			}
			if i%15 == 0 {
				kind = "video"
			}
			if _, err := insert.ExecContext(ctx, account.ID, kind, fmt.Sprint("m/", i), prompt, fmt.Sprint("model-", i%6),
				start+int64(i)*(365*24*3600*1000/int64(n)), origin, hidden, review, deleted, verdict, viewed); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, "ANALYZE")
		return err
	})
	if err != nil {
		b.Fatal(err)
	}
	return db, account.ID
}

// BenchmarkGallery times the requests the gallery makes on each refetch, on 100,000 items.
func BenchmarkGallery(b *testing.B) {
	db, account := galleryBench(b, 100_000)
	image := listing.GalleryFilter{Kind: "image"}
	for name, read := range map[string]func(context.Context) error{
		"Page": func(ctx context.Context) error {
			_, err := db.Listing.Gallery(ctx, account, image, nil, 60)
			return err
		},
		"Counts": func(ctx context.Context) error {
			_, err := db.Listing.CountPages(ctx, account, "image")
			return err
		},
		"Timeline": func(ctx context.Context) error {
			_, err := db.Listing.Timeline(ctx, account, image, time.UTC, "month")
			return err
		},
		"Facets": func(ctx context.Context) error {
			_, err := db.Listing.Facets(ctx, account, listing.GalleryFilter{Kind: "image", Review: "reviewed"})
			return err
		},
	} {
		b.Run(name, func(b *testing.B) {
			for b.Loop() {
				if err := read(b.Context()); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// TestPageCountsMatchTheirPages checks the counts, read beside each other, against what each page's filter keeps.
func TestPageCountsMatchTheirPages(t *testing.T) {
	t.Parallel()
	db, account := galleryBench(t, 400)
	got, err := db.Listing.CountPages(t.Context(), account, "image")
	if err != nil {
		t.Fatal(err)
	}
	if got.All == 0 || got.Archived == 0 || got.Civitai == 0 || got.Disliked == 0 || got.Dream == 0 || got.Imported == 0 || got.Liked == 0 || got.Reddit == 0 || got.Review == 0 || got.Uploads == 0 {
		t.Fatalf("the fixture leaves a page empty: %+v", got)
	}
	unviewed := false
	for page, filter := range map[*int]listing.GalleryFilter{
		&got.All:         {},
		&got.Archived:    {Review: "archived"},
		&got.Chats:       {Chats: true},
		&got.Civitai:     {Origins: []string{"civitai"}},
		&got.Compared:    {Comparison: "compared"},
		&got.Comparisons: {Comparisons: true},
		&got.Disliked:    {Verdict: "hide"},
		&got.Dream:       {Origins: []string{"dream"}},
		&got.Imported:    {Imported: true},
		&got.Liked:       {Verdict: "star"},
		&got.Reddit:      {Origins: []string{"reddit"}},
		&got.Review:      {Review: "pending", Verdict: "neutral", Viewed: &unviewed},
		&got.Runs:        {Folded: true},
		&got.Uploads:     {Uploads: true},
	} {
		filter.Kind = "image"
		if want, err := db.Listing.CountGallery(t.Context(), account, filter); err != nil || *page != want {
			t.Errorf("%+v: counted %d, its page keeps %d (%v)", filter, *page, want, err)
		}
	}
}

// BenchmarkRequestReads times the reads every request makes before its own: the session, and the
// item whose file it serves.
func BenchmarkRequestReads(b *testing.B) {
	db, account := galleryBench(b, 1000)
	if err := db.Accounts.SaveSession(b.Context(), account, "bench", ""); err != nil {
		b.Fatal(err)
	}
	b.Run("Session", func(b *testing.B) {
		for b.Loop() {
			if _, _, err := db.Accounts.Session(b.Context(), "bench"); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("MediaFile", func(b *testing.B) {
		for b.Loop() {
			if _, err := db.Items.MediaFile(b.Context(), account, 500); err != nil {
				b.Fatal(err)
			}
		}
	})
}
