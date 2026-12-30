package listing_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// searchBench fills a gallery with n made-up items written as real ones are: a prompt of 60 words, a
// caption of 30, a title of four and 12 tags, whose words are as unevenly used as English's.
func searchBench(b testing.TB, n int) (*store.Store, int64) {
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
	random := rand.New(rand.NewPCG(1, 2))
	words := strings.Fields("a the of in with and on at woman light portrait street soft night city man red dress golden rain walking window " +
		"standing sunset neon forest wet beach blue running mountain rainy umbrella snow dancing lighthouse bicycle raining harbour")
	const syllables = "ba de fi go lu ma ne po ri su ta ve wo xi yo za"
	parts := strings.Fields(syllables)
	for i := len(words); i < 12000; i++ {
		words = append(words, parts[i%16]+parts[i/16%16]+parts[i/256%16]+parts[i/4096])
	}
	common := rand.NewZipf(random, 1.1, 8, uint64(len(words)-1))
	write := func(n int) string {
		out := make([]string, n)
		for i := range out {
			out[i] = words[common.Uint64()]
		}
		return strings.Join(out, " ")
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	err = db.Write(ctx, func(tx *sql.Tx) error {
		// The word index grows past the default cache long before it is full.
		if _, err := tx.ExecContext(ctx, "PRAGMA cache_size = -1000000"); err != nil {
			return err
		}
		insert, err := tx.PrepareContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,title,caption,tags,model,created_at,origin,review)
			VALUES (?,'image',?,1024,1024,0,'image/png',?,?,?,?,?,?,'composer','reviewed') RETURNING id`)
		if err != nil {
			return err
		}
		for i := range n {
			tags := make([]string, 12)
			for t := range tags {
				tags[t] = write(1 + t%2)
			}
			raw, _ := json.Marshal(tags)
			var id int64
			if err := insert.QueryRowContext(ctx, account.ID, fmt.Sprint("m/", i), write(60), write(4), write(30), string(raw), fmt.Sprint("model-", i%6),
				start+int64(i)*(365*24*3600*1000/int64(n))).Scan(&id); err != nil {
				return err
			}
			if i%2 == 0 {
				if _, err := tx.ExecContext(ctx, "INSERT INTO media_loras VALUES (?,?,?)", id, account.ID, fmt.Sprint("lora-", i%40)); err != nil {
					return err
				}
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

// BenchmarkSearch times what a typed search asks for, on 60,000 items.
func BenchmarkSearch(b *testing.B) {
	db, account := searchBench(b, 60_000)
	for _, search := range []string{"lighthouse", "woman", "rainy street", "a rainy street at night", "a woman in a red dress walking on a beach at sunset",
		"lighthuse", "golden woman standing in soft neon light by a wet window at night in the rain, red umbrella, blue forest street, sunset portrait of a man dancing"} {
		filter := listing.GalleryFilter{Kind: "image", Search: search, Ranked: listing.Ranks(search)}
		n, err := db.Listing.CountGallery(b.Context(), account, filter)
		if err != nil {
			b.Fatal(err)
		}
		for name, read := range map[string]func(context.Context) error{
			"Page": func(ctx context.Context) error {
				_, err := db.Listing.Gallery(ctx, account, filter, nil, 101)
				return err
			},
			"Timeline": func(ctx context.Context) error {
				_, err := db.Listing.Timeline(ctx, account, filter, time.UTC, "day")
				return err
			},
			"Facets": func(ctx context.Context) error {
				_, err := db.Listing.Facets(ctx, account, filter)
				return err
			},
		} {
			b.Run(fmt.Sprintf("%s/%s/%d", name, strings.ReplaceAll(search, " ", "-"), n), func(b *testing.B) {
				for b.Loop() {
					if err := read(b.Context()); err != nil {
						b.Fatal(err)
					}
				}
			})
		}
	}
}
