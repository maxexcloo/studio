package store_test

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// galleryBench fills a gallery like a busy Dream account's: n items over a year, most of them
// Dream's hidden passes, a few deleted, half of the rest pending review.
func galleryBench(b *testing.B, n int) (*store.Store, int64) {
	ctx := b.Context()
	db, err := store.Open(ctx, filepath.Join(b.TempDir(), "studio.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { db.Close() })
	account, err := db.Account(ctx, "bench", "Bench")
	if err != nil {
		b.Fatal(err)
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	err = db.Write(ctx, func(tx *sql.Tx) error {
		insert, err := tx.PrepareContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,hidden,review,deleted_at)
			VALUES (?,?,?,1024,1024,0,'image/png','a gum tree',?,?,?,?,?,?)`)
		if err != nil {
			return err
		}
		for i := range n {
			kind, origin, hidden, review := "image", "composer", 0, "reviewed"
			var deleted any
			switch {
			case i%10 < 7:
				origin, hidden = "dream", 1
			case i%10 == 7:
				origin = "dream"
			case i%20 == 8:
				deleted = start
			}
			if i%2 == 0 {
				review = "pending"
			}
			if i%15 == 0 {
				kind = "video"
			}
			if _, err := insert.ExecContext(ctx, account.ID, kind, fmt.Sprint("m/", i), fmt.Sprint("model-", i%6),
				start+int64(i)*(365*24*3600*1000/int64(n)), origin, hidden, review, deleted); err != nil {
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
	image := store.GalleryFilter{Kind: "image"}
	for name, read := range map[string]func(context.Context) error{
		"Page": func(ctx context.Context) error {
			_, err := db.Gallery(ctx, account, image, nil, 60)
			return err
		},
		"Counts": func(ctx context.Context) error {
			_, err := db.CountPages(ctx, account, "image")
			return err
		},
		"Timeline": func(ctx context.Context) error {
			_, err := db.Timeline(ctx, account, image, time.UTC, "month")
			return err
		},
		"Facets": func(ctx context.Context) error {
			_, err := db.Facets(ctx, account, store.GalleryFilter{Kind: "image", Review: "reviewed"})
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
