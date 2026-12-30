package gallery

import (
	"database/sql"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Best First deals what looks like the likes first with a wildcard now and then, keeps its order for
// a seed as items are rated, and lists every item once across its pages.
func TestBestFirstOnlyReorders(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	s := New(db, nil, nil, nil, events.New(), config.Models{Embedding: "embedder"}, config.Background{Embeddings: true}, nil)
	var created int64
	add := func(verdict string, vector []float32) int64 {
		t.Helper()
		created++
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,mime,path,prompt,model,width,height,duration,verdict,created_at)
				VALUES (?,'image','image/png',?,'','',64,64,0,?,?) RETURNING id`, a.ID, string(rune('a'+created)), verdict, created).Scan(&id); err != nil || vector == nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO media_vectors(media_id,account_id,model,vector) VALUES (?,?,'embedder',?)", id, a.ID, items.EncodeVector(vector))
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	unread := add("neutral", nil)
	var good, bad []int64
	for range 12 {
		good = append(good, add("neutral", []float32{1, 0}))
		bad = append(bad, add("neutral", []float32{0, 1}))
	}
	filter := listing.GalleryFilter{Kind: "image", Verdict: "neutral", Sort: "best", Seed: "one"}
	list := func() []int64 {
		t.Helper()
		var ids []int64
		for offset := 0; ; offset += 10 {
			page, err := db.Listing.Gallery(ctx, a.ID, filter, &listing.GalleryPosition{Offset: offset}, 10)
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range page {
				ids = append(ids, item.ID)
			}
			if len(page) < 10 {
				return ids
			}
		}
	}
	if ready, err := s.RanksBest(ctx, a.ID); err != nil || ready {
		t.Fatalf("ranks without ratings: %v %v", ready, err)
	}
	if ids := list(); len(ids) != 25 || ids[0] != bad[11] || ids[24] != unread {
		t.Fatalf("without ratings, want newest first: %v", ids)
	}
	for range bestRatings {
		add("star", []float32{1, 0})
		add("hide", []float32{0, 1})
	}
	s.vectors = newVectorCache(4)
	if ready, err := s.RanksBest(ctx, a.ID); err != nil || !ready {
		t.Fatalf("should rank: %v %v", ready, err)
	}
	filter.Seed = "two"
	ids := list()
	if len(ids) != 25 || ids[24] != unread || !slices.Equal(ids[:7], []int64{good[11], good[10], good[9], good[8], good[7], good[6], good[5]}) || !slices.Contains(bad, ids[7]) {
		t.Fatalf("best first: %v", ids)
	}
	if once := slices.Compact(slices.Sorted(slices.Values(ids))); len(once) != 25 {
		t.Fatalf("an item listed twice: %v", ids)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE media SET verdict='star' WHERE id=?", ids[0])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if after := list(); !slices.Equal(after, ids[1:]) {
		t.Fatalf("rating one moved the rest: %v, want %v", after, ids[1:])
	}
}
