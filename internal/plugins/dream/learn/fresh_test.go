package learn

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

func shelfBases(g dreamtest.Shelf, kind, source string) (ids []int64) {
	g.T.Helper()
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		bases, err := LikedBases(ctx, tx, g.A.ID, kind, source, 100, true)
		for _, b := range bases {
			ids = append(ids, b.ID)
		}
		return err
	})
	return ids
}

// A picture counts as animated through any picture it was made from or that was made from it, a new scene
// too, a clip since deleted, any Dream card's clip and a job still to run; not through a clip that failed.
func TestAnAnimatedPictureIsNeverAnimatedAgain(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		animate func(g dreamtest.Shelf, picture int64)
		again   bool
	}{
		"nothing": {func(dreamtest.Shelf, int64) {}, true},
		"a copy's clip": {func(g dreamtest.Shelf, picture int64) {
			g.Clip(g.Image("edit", map[string]any{"parent_id": picture, "action": "edit", "hidden": 1}), nil)
		}, false},
		"its original's clip": {func(g dreamtest.Shelf, picture int64) {
			original := g.Image("original", map[string]any{"hidden": 1})
			g.Exec("UPDATE media SET parent_id=?,action='recreate' WHERE id=?", original, picture)
			g.Clip(original, nil)
		}, false},
		"a sibling's clip": {func(g dreamtest.Shelf, picture int64) {
			original := g.Image("original", map[string]any{"hidden": 1})
			g.Exec("UPDATE media SET parent_id=?,action='edit' WHERE id=?", original, picture)
			g.Clip(g.Image("variation", map[string]any{"parent_id": original, "action": "recreate", "hidden": 1}), nil)
		}, false},
		"its upscale's clip": {func(g dreamtest.Shelf, picture int64) {
			upscale := g.Image("upscale", map[string]any{"hidden": 1})
			g.Exec("UPDATE media SET upscale_id=? WHERE id=?", upscale, picture)
			g.Clip(upscale, nil)
		}, false},
		"a comparison side's clip": {func(g dreamtest.Shelf, picture int64) {
			job := g.Job("image", "done", picture, 0)
			g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.Card("image", "comparison", "decided", nil), job)
			g.Clip(g.Image("side", map[string]any{"parent_id": picture, "origin": "dream", "job_id": job, "hidden": 1}), nil)
		}, false},
		"a new scene's clip": {func(g dreamtest.Shelf, picture int64) {
			g.Clip(g.Image("scene", map[string]any{"parent_id": picture, "origin": "dream", "hidden": 1}), nil)
		}, false},
		"a deleted clip": {func(g dreamtest.Shelf, picture int64) {
			g.Exec("DELETE FROM media WHERE id=?", g.Clip(picture, nil))
		}, false},
		"a retired clip": {func(g dreamtest.Shelf, picture int64) {
			g.Image("clip", map[string]any{"kind": "video", "parent_id": picture, "deleted_at": 1})
		}, false},
		"a queued job":    {func(g dreamtest.Shelf, picture int64) { g.Job("video", "queued", picture, 0) }, false},
		"a running job":   {func(g dreamtest.Shelf, picture int64) { g.Job("video", "running", picture, 0) }, false},
		"a failed job":    {func(g dreamtest.Shelf, picture int64) { g.Job("video", "failed", picture, 0) }, true},
		"a cancelled job": {func(g dreamtest.Shelf, picture int64) { g.Job("video", "cancelled", picture, 0) }, true},
		"another account's": {func(g dreamtest.Shelf, picture int64) {
			g.Exec("INSERT INTO accounts(id,subject,name) VALUES (99,'other','Other')")
			g.Exec("UPDATE jobs SET account_id=99 WHERE id=?", g.Job("video", "done", picture, 0))
		}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := dreamtest.NewShelf(t)
			picture := g.Image("a lantern", map[string]any{"verdict": "star"})
			c.animate(g, picture)
			if got := shelfBases(g, "image", "animate"); slices.Contains(got, picture) != c.again {
				t.Errorf("animated again: %t, want %t", !c.again, c.again)
			}
		})
	}
	for _, source := range []string{"animate", "love", "comparison", "remaster", "extend", "project"} {
		for status, again := range map[string]bool{"pending": false, "decided": false, "failed": true, "withdrawn": true} {
			t.Run(source+" "+status, func(t *testing.T) {
				t.Parallel()
				g := dreamtest.NewShelf(t)
				picture := g.Image("a lantern", map[string]any{"verdict": "star"})
				g.Card("video", source, status, map[string]any{"inputs": fmt.Sprintf(`{"referenceIds":[%d]}`, picture)})
				if got := shelfBases(g, "image", "animate"); slices.Contains(got, picture) != again {
					t.Errorf("animated again: %t, want %t", !again, again)
				}
			})
		}
	}
}

// Work goes first by how it was taken, then what the person went on from by how often and how long ago; and
// what Dream ever made something of, in whatever way, never comes back.
func TestEachSourceIsUsedOnce(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	use := func(id int64, times int, last int64) int64 {
		for i := range times {
			g.Job("image", "done", id, last-int64(i))
		}
		return id
	}
	often := use(g.Image("often", dreamtest.Star), 10, 1)
	onceLately := use(g.Image("once lately", dreamtest.Star), 1, 900)
	once := use(g.Image("once", dreamtest.Star), 1, 100)
	twice := use(g.Image("twice", dreamtest.Star), 2, 50)
	imported := g.Image("", map[string]any{"verdict": "star", "origin": "civitai", "caption": "a pier at dusk"})
	composed := g.Image("composed", nil)
	accepted := g.Image("accepted", map[string]any{"origin": "dream"})
	g.Choose(g.Card("image", "explore", "decided", nil), accepted, "keep")
	collection := g.Image("collected", nil)
	g.Exec("INSERT INTO gallery_collections(account_id,id,name) VALUES (?,'c','C')", g.A.ID)
	g.Exec("INSERT INTO gallery_collection_media(account_id,collection_id,media_id) VALUES (?,'c',?)", g.A.ID, collection)
	liked := g.Image("liked", dreamtest.Star)
	g.Card("image", "revisit", "failed", map[string]any{"source_id": liked})
	for _, source := range []string{"love", "comparison", "revisit", "change", "series", "steer", "animate"} {
		for _, kind := range []string{"image", "video"} {
			g.Card(kind, source, "decided", map[string]any{"source_id": g.Image("used by "+source+" "+kind, dreamtest.Star), "created_at": 1})
		}
	}

	// None of these may start anything.
	g.Image("fresh", map[string]any{"created_at": time.Now().UnixMilli()})
	g.Image("disliked", map[string]any{"verdict": "hide"})
	g.Image("hidden", map[string]any{"verdict": "star", "hidden": 1})
	g.Image("deleted", map[string]any{"verdict": "star", "deleted_at": 1})
	g.Image("upload", map[string]any{"origin": "upload"})
	g.Image("", dreamtest.Star)
	g.Choose(g.Card("image", "explore", "decided", nil), g.Image("discarded", nil), "pass")

	pair := func(ids []int64) []int64 { slices.Sort(ids); return ids }
	got := shelfBases(g, "image", "animate")
	if len(got) != 9 || got[0] != liked || !slices.Equal(pair(got[1:3]), pair([]int64{accepted, collection})) ||
		!slices.Equal(pair(got[3:5]), pair([]int64{composed, imported})) || !slices.Equal(got[5:], []int64{once, onceLately, twice, often}) {
		t.Fatalf("bases %v, want liked %d, accepted %d and collected %d, composed %d and imported %d, then %v", got,
			liked, accepted, collection, composed, imported, []int64{once, onceLately, twice, often})
	}
	// An import has neither the model nor the settings a comparison runs on.
	if got := shelfBases(g, "image", "comparison"); len(got) != 8 || slices.Contains(got, imported) {
		t.Fatalf("a comparison may start from %v", got)
	}
}

// A side of a comparison, once liked, starts no other comparison, nor does a side of one made from it; it may
// still get its first video.
func TestAComparisonsSideStartsNoOther(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	source := g.Image("a pier", dreamtest.Star)
	if got := shelfBases(g, "image", "comparison"); !slices.Equal(got, []int64{source}) {
		t.Fatalf("a liked picture should be compared: %v", got)
	}
	g.Card("image", "comparison", "decided", map[string]any{"source_id": source, "created_at": 1})
	side := g.Image("a side", map[string]any{"verdict": "star", "origin": "dream", "parent_id": source})
	g.Image("a side's side", map[string]any{"verdict": "star", "origin": "dream", "parent_id": side})
	if got := shelfBases(g, "image", "comparison"); len(got) != 0 {
		t.Errorf("a comparison would start from %v, of a line already compared", got)
	}
	if got := shelfBases(g, "image", "animate"); !slices.Contains(got, side) {
		t.Errorf("a liked side should still get its video: %v", got)
	}
}

// Images without notes or a chat get as many turns as those with, however many of those there are.
func TestPlainImagesAreNotStarved(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	for i := range 200 {
		g.Image(fmt.Sprint("chat ", i), map[string]any{"verdict": "star", "origin": "chat", "origin_ref": "c"})
	}
	plain := []int64{g.Image("plain", dreamtest.Star), g.Image("plainer", dreamtest.Star)}
	led := 0
	for range 30 {
		got := shelfBases(g, "image", "animate")
		if !slices.Contains(got[:4], plain[0]) || !slices.Contains(got[:4], plain[1]) {
			t.Fatalf("the plain images wait behind the chat's: %v", got[:4])
		}
		if slices.Contains(plain, got[0]) {
			led++
		}
	}
	if led == 0 || led == 30 {
		t.Fatalf("plain images led %d of 30 draws", led)
	}
}
