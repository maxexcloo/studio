package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// shelf adds rows to a fresh store and reads what Dream would start from.
type shelf struct {
	t  *testing.T
	db *store.Store
	a  store.Account
}

func newShelf(t *testing.T) shelf {
	db, a := dreamStore(t)
	return shelf{t, db, a}
}

// add inserts a row of a table, named by its columns, and returns its ID.
func (g shelf) add(table string, row map[string]any) (id int64) {
	g.t.Helper()
	columns, marks, values := "account_id", "?", []any{g.a.ID}
	for name, value := range row {
		columns, marks, values = columns+","+name, marks+",?", append(values, value)
	}
	if err := g.db.Write(g.t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("INSERT INTO "+table+"("+columns+") VALUES ("+marks+") RETURNING id", values...).Scan(&id)
	}); err != nil {
		g.t.Fatal(err)
	}
	return id
}

func (g shelf) exec(query string, args ...any) {
	g.t.Helper()
	if err := g.db.Write(g.t.Context(), func(tx *sql.Tx) error { _, err := tx.Exec(query, args...); return err }); err != nil {
		g.t.Fatal(err)
	}
}

func with(row, more map[string]any) map[string]any {
	for name, value := range more {
		row[name] = value
	}
	return row
}

func (g shelf) image(prompt string, more map[string]any) int64 {
	g.t.Helper()
	return g.add("media", with(map[string]any{"kind": "image", "path": "x", "width": 1, "height": 1, "duration": 0, "mime": "image/png", "prompt": prompt, "model": "m", "created_at": 0}, more))
}

// job is a job of a kind that refers to a picture.
func (g shelf) job(kind, status string, picture int64, at int64) int64 {
	g.t.Helper()
	id := g.add("jobs", map[string]any{"kind": kind, "model": "m", "request": "{}", "status": status, "created_at": at, "updated_at": at})
	g.exec("INSERT INTO job_references(job_id,position,media_id,role) VALUES (?,0,?,?)", id, picture, map[string]string{"video": "start", "image": "reference"}[kind])
	return id
}

// clip is a finished clip that starts on a picture.
func (g shelf) clip(picture int64, more map[string]any) int64 {
	g.t.Helper()
	return g.image("it sways", with(map[string]any{"kind": "video", "mime": "video/mp4", "job_id": g.job("video", "done", picture, 0)}, more))
}

func (g shelf) card(kind, source, status string, more map[string]any) int64 {
	g.t.Helper()
	return g.add("dream_cards", with(map[string]any{"format": "single", "kind": kind, "source": source, "status": status, "prompt": "p", "reason": "r",
		"created_at": time.Now().UnixMilli()}, more))
}

func (g shelf) choose(card, media int64, choice string) {
	g.t.Helper()
	g.exec("INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice)
}

func (g shelf) read(read func(ctx context.Context, tx *sql.Tx) error) {
	g.t.Helper()
	if err := g.db.Read(g.t.Context(), func(tx *sql.Tx) error { return read(g.t.Context(), tx) }); err != nil {
		g.t.Fatal(err)
	}
}

func (g shelf) bases(kind, source string) (ids []int64) {
	g.t.Helper()
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		bases, err := likedBases(ctx, tx, g.a.ID, kind, source, 100, true)
		for _, b := range bases {
			ids = append(ids, b.id)
		}
		return err
	})
	return ids
}

var star = map[string]any{"verdict": "star"}

// A picture counts as animated through any copy of it, a clip since deleted, any Dream card's clip and
// a job still to run; not through a new scene made from it, or a clip that failed.
func TestAnAnimatedPictureIsNeverAnimatedAgain(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		animate func(g shelf, picture int64)
		again   bool
	}{
		"nothing": {func(shelf, int64) {}, true},
		"a copy's clip": {func(g shelf, picture int64) {
			g.clip(g.image("edit", map[string]any{"parent_id": picture, "action": "edit", "hidden": 1}), nil)
		}, false},
		"its original's clip": {func(g shelf, picture int64) {
			original := g.image("original", map[string]any{"hidden": 1})
			g.exec("UPDATE media SET parent_id=?,action='recreate' WHERE id=?", original, picture)
			g.clip(original, nil)
		}, false},
		"a sibling's clip": {func(g shelf, picture int64) {
			original := g.image("original", map[string]any{"hidden": 1})
			g.exec("UPDATE media SET parent_id=?,action='edit' WHERE id=?", original, picture)
			g.clip(g.image("variation", map[string]any{"parent_id": original, "action": "recreate", "hidden": 1}), nil)
		}, false},
		"its upscale's clip": {func(g shelf, picture int64) {
			upscale := g.image("upscale", map[string]any{"hidden": 1})
			g.exec("UPDATE media SET upscale_id=? WHERE id=?", upscale, picture)
			g.clip(upscale, nil)
		}, false},
		"a comparison side's clip": {func(g shelf, picture int64) {
			job := g.job("image", "done", picture, 0)
			g.exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.card("image", "comparison", "decided", nil), job)
			g.clip(g.image("side", map[string]any{"parent_id": picture, "origin": "dream", "job_id": job, "hidden": 1}), nil)
		}, false},
		"a new scene's clip": {func(g shelf, picture int64) {
			g.clip(g.image("scene", map[string]any{"parent_id": picture, "origin": "dream", "hidden": 1}), nil)
		}, true},
		"a deleted clip": {func(g shelf, picture int64) {
			g.exec("DELETE FROM media WHERE id=?", g.clip(picture, nil))
		}, false},
		"a retired clip": {func(g shelf, picture int64) {
			g.image("clip", map[string]any{"kind": "video", "parent_id": picture, "deleted_at": 1})
		}, false},
		"a queued job":    {func(g shelf, picture int64) { g.job("video", "queued", picture, 0) }, false},
		"a running job":   {func(g shelf, picture int64) { g.job("video", "running", picture, 0) }, false},
		"a failed job":    {func(g shelf, picture int64) { g.job("video", "failed", picture, 0) }, true},
		"a cancelled job": {func(g shelf, picture int64) { g.job("video", "cancelled", picture, 0) }, true},
		"another account's": {func(g shelf, picture int64) {
			g.exec("INSERT INTO accounts(id,subject,name) VALUES (99,'other','Other')")
			g.exec("UPDATE jobs SET account_id=99 WHERE id=?", g.job("video", "done", picture, 0))
		}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := newShelf(t)
			picture := g.image("a lantern", map[string]any{"verdict": "star"})
			c.animate(g, picture)
			if got := g.bases("image", "animate"); slices.Contains(got, picture) != c.again {
				t.Errorf("animated again: %t, want %t", !c.again, c.again)
			}
		})
	}
	for _, source := range []string{"animate", "love", "comparison", "remaster", "extend", "project"} {
		for status, again := range map[string]bool{"pending": false, "decided": false, "failed": true, "withdrawn": true} {
			t.Run(source+" "+status, func(t *testing.T) {
				t.Parallel()
				g := newShelf(t)
				picture := g.image("a lantern", map[string]any{"verdict": "star"})
				g.card("video", source, status, map[string]any{"inputs": fmt.Sprintf(`{"referenceIds":[%d]}`, picture)})
				if got := g.bases("image", "animate"); slices.Contains(got, picture) != again {
					t.Errorf("animated again: %t, want %t", !again, again)
				}
			})
		}
	}
}

// Unused work goes first by how it was taken, then used work by how often and how long ago it was used.
func TestBasesGoFromUnusedToLeastUsed(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	use := func(id int64, times int, last int64) int64 {
		for i := range times {
			g.job("image", "done", id, last-int64(i))
		}
		return id
	}
	often := use(g.image("often", star), 10, 1)
	onceLately := use(g.image("once lately", star), 1, 900)
	once := use(g.image("once", star), 1, 100)
	twice := use(g.image("twice", star), 2, 50)
	imported := g.image("", map[string]any{"verdict": "star", "origin": "civitai", "caption": "a pier at dusk"})
	composed := g.image("composed", nil)
	accepted := g.image("accepted", map[string]any{"origin": "dream"})
	g.choose(g.card("image", "explore", "decided", nil), accepted, "keep")
	collection := g.image("collected", nil)
	g.exec("INSERT INTO gallery_collections(account_id,id,name) VALUES (?,'c','C')", g.a.ID)
	g.exec("INSERT INTO gallery_collection_media(account_id,collection_id,media_id) VALUES (?,'c',?)", g.a.ID, collection)
	liked := g.image("liked", star)
	// A love pair comes with every like, so it is no use of one.
	g.card("image", "love", "pending", map[string]any{"source_id": liked})

	// None of these may start anything.
	g.image("fresh", map[string]any{"created_at": time.Now().UnixMilli()})
	g.image("disliked", map[string]any{"verdict": "hide"})
	g.image("hidden", map[string]any{"verdict": "star", "hidden": 1})
	g.image("deleted", map[string]any{"verdict": "star", "deleted_at": 1})
	g.image("upload", map[string]any{"origin": "upload"})
	g.image("", star)
	g.choose(g.card("image", "explore", "decided", nil), g.image("discarded", nil), "pass")

	pair := func(ids []int64) []int64 { slices.Sort(ids); return ids }
	got := g.bases("image", "revisit")
	if len(got) != 9 || got[0] != liked || !slices.Equal(pair(got[1:3]), pair([]int64{accepted, collection})) ||
		!slices.Equal(pair(got[3:5]), pair([]int64{composed, imported})) || !slices.Equal(got[5:], []int64{once, onceLately, twice, often}) {
		t.Fatalf("bases %v, want liked %d, accepted %d and collected %d, composed %d and imported %d, then %v", got,
			liked, accepted, collection, composed, imported, []int64{once, onceLately, twice, often})
	}
	// An import has neither the model nor the settings a series or a change runs on.
	if got := g.bases("image", "series"); len(got) != 8 || slices.Contains(got, imported) {
		t.Fatalf("a series may start from %v", got)
	}
}

// Images without notes or a chat get as many turns as those with, however many of those there are.
func TestPlainImagesAreNotStarved(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	for i := range 200 {
		g.image(fmt.Sprint("chat ", i), map[string]any{"verdict": "star", "origin": "chat", "origin_ref": "c"})
	}
	plain := []int64{g.image("plain", star), g.image("plainer", star)}
	led := 0
	for range 30 {
		got := g.bases("image", "animate")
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

// What Taste never wants rules out an image by its caption or tags as by its prompt.
func TestNeverRulesOutWhatAnImageShows(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	allowed := g.image("a lantern", nil)
	g.image("a clown", nil)
	g.image("a circus", map[string]any{"caption": "A clown waves."})
	g.image("a tent", map[string]any{"tags": `["clown"]`})
	g.image("", map[string]any{"verdict": "star", "origin": "reddit", "caption": "A clown waves."})
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		bases, err := likedBases(ctx, tx, g.a.ID, "image", "animate", 20, true)
		got := builder{steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clown", Never: true}}}}}.usable(bases)
		if len(bases) != 5 || len(got) != 1 || got[0].id != allowed {
			t.Errorf("of %d bases, usable %+v", len(bases), got)
		}
		return err
	})
}

// Liking clip after clip of one picture grows one love pair of it, which Undo gives back.
func TestAPictureGetsOneLovePair(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	s := &service{Store: g.db, Core: domains.New(domains.Offers{Taste: unapplied{tasted(g.db, nil).Taste()}})}
	picture, other := g.image("a lantern", star), g.image("a pier", star)
	like := func(source string, picture int64) int64 {
		t.Helper()
		card := g.card("video", source, "ready", nil)
		clip := g.clip(picture, map[string]any{"hidden": 1})
		g.exec("INSERT INTO dream_jobs(card_id,job_id) SELECT ?,job_id FROM media WHERE id=?", card, clip)
		var out decision
		if err := g.db.Write(t.Context(), func(tx *sql.Tx) (err error) {
			out, err = s.decide(t.Context(), tx, g.a.ID, card, feedback{named: named{ID: card}, Action: "like"})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return out.variation
	}
	pair := like("animate", picture)
	if pair == 0 {
		t.Fatal("a liked clip should grow a love pair")
	}
	for _, source := range []string{"love", "animate", "extend"} {
		if like(source, picture) != 0 {
			t.Errorf("a liked %s clip grew another love pair from the same picture", source)
		}
	}
	if like("animate", other) == 0 {
		t.Error("another picture's clip should grow its own love pair")
	}
	g.exec("UPDATE dream_cards SET status='withdrawn' WHERE id=?", pair)
	if like("love", picture) != 0 {
		t.Error("a love take grew a love pair")
	}
	if like("animate", picture) == 0 {
		t.Error("with its pair withdrawn, the picture should grow one again")
	}
}

// Two clips of one picture are one to remaster or compare: a card for either stands for both.
func TestClipsOfOnePictureAreRemadeOnce(t *testing.T) {
	t.Parallel()
	month := time.Now().Add(-retakeRest - time.Hour).UnixMilli()
	for name, c := range map[string]struct {
		source, status       string
		at                   int64
		remastered, compared bool
	}{
		"no card":                 {"animate", "decided", 1, true, true},
		"a remaster":              {"remaster", "decided", 0, false, false},
		"an old remaster":         {"remaster", "decided", month, false, true},
		"a withdrawn remaster":    {"remaster", "withdrawn", 0, true, true},
		"a comparison":            {"comparison", "ready", 0, false, false},
		"an old comparison":       {"comparison", "decided", month, true, true},
		"a love pair":             {"love", "pending", 0, false, false},
		"an old love pair":        {"love", "decided", month, true, true},
		"a love pair that failed": {"love", "failed", 0, true, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := newShelf(t)
			picture := g.image("a lantern", star)
			first := g.clip(picture, map[string]any{"verdict": "star", "width": 832, "height": 480})
			second := g.clip(picture, map[string]any{"verdict": "star", "width": 832, "height": 480})
			at := c.at
			if at == 0 {
				at = time.Now().UnixMilli()
			}
			g.card("video", c.source, c.status, map[string]any{"source_id": first, "created_at": at})
			g.read(func(ctx context.Context, tx *sql.Tx) error {
				b := builder{tx: tx, ctx: ctx, account: g.a, kind: "video", provider: store.ProviderRadiance, models: []string{"full"},
					cards: map[string]queue.Capabilities{"full": {StartFrame: true}}, shapes: map[string]shape{"m": {width: 832, height: 480}, "full": {rank: 2, width: 832, height: 480}}}
				again, _, err := b.remake(true, second)
				if (again.SourceID != nil) != c.remastered {
					t.Errorf("remastered: %t", again.SourceID != nil)
				}
				return err
			})
			if got := g.bases("video", "comparison"); slices.Contains(got, second) != c.compared {
				t.Errorf("clips to compare: %v", got)
			}
		})
	}
}

// Draft First still remakes a draft once its like has grown a love pair.
func TestADraftIsRemadeBesideItsLovePair(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	clip := g.clip(g.image("a lantern", star), map[string]any{"width": 832, "height": 480})
	g.choose(g.card("video", "animate", "decided", map[string]any{"decided_at": time.Now().UnixMilli()}), clip, "like")
	g.card("video", "love", "pending", map[string]any{"source_id": clip})
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		b := builder{tx: tx, ctx: ctx, account: g.a, kind: "video", provider: store.ProviderRadiance, models: []string{"full"}, settings: personal{DraftFirst: true},
			cards: map[string]queue.Capabilities{"full": {StartFrame: true}}, shapes: map[string]shape{"m": {width: 832, height: 480, quick: true}, "full": {rank: 2, width: 832, height: 480}}}
		c, _, err := b.remake(false, 0)
		if c.SourceID == nil {
			t.Error("the liked draft wasn't remade")
		}
		return err
	})
}

// A continuation takes turns with other clips.
func TestContinuationsTakeTurns(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	clip := g.clip(g.image("a lantern", star), nil)
	g.choose(g.card("video", "animate", "decided", map[string]any{"decided_at": time.Now().UnixMilli()}), clip, "keep")
	continued := func() (yes bool) {
		g.read(func(ctx context.Context, tx *sql.Tx) error {
			b := builder{tx: tx, ctx: ctx, account: g.a, kind: "video", provider: store.ProviderRadiance, models: []string{"m"},
				settings: personal{TargetLength: autoLength}, cards: map[string]queue.Capabilities{"m": {StartFrame: true}}}
			c, err := b.pacedContinuation()
			yes = c.SourceID != nil
			return err
		})
		return yes
	}
	if !continued() {
		t.Fatal("a kept clip should be continued")
	}
	g.card("video", "extend", "pending", nil)
	if continued() {
		t.Fatal("two continuations ran in a row")
	}
	g.card("video", "animate", "pending", nil)
	if !continued() {
		t.Fatal("after another clip, the kept one should be continued")
	}
}

// Taste ideas go round every liked prompt, past the best liked, before repeating the least used,
// whichever of Dream's cards used it.
func TestTheBasisGoesRoundEverythingLiked(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	prompts := make([]taste.Liked, likedPool+100)
	for i := range prompts {
		prompts[i].Prompt = fmt.Sprint("prompt ", i)
	}
	basis := func(prompts []taste.Liked) (got string) {
		g.read(func(ctx context.Context, tx *sql.Tx) (err error) {
			got, err = builder{tx: tx, ctx: ctx, account: g.a, prompts: prompts, rng: seeded()}.basis()
			return err
		})
		return got
	}
	deep := false
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		b := builder{tx: tx, ctx: ctx, account: g.a, prompts: prompts, rng: seeded()}
		for range 60 {
			got, err := b.basis()
			if err != nil {
				return err
			}
			deep = deep || slices.ContainsFunc(prompts[likedPool:], func(l taste.Liked) bool { return l.Prompt == got })
		}
		return nil
	})
	if !deep {
		t.Error("no basis came from past the best liked")
	}
	likes := func(prompt string) map[string]any {
		raw, _ := json.Marshal(inputs{Likes: []string{prompt}})
		return map[string]any{"inputs": string(raw)}
	}
	g.card("image", "revisit", "decided", likes("prompt 0"))
	g.card("video", "animate", "decided", map[string]any{"source_id": g.image("prompt 1", nil)})
	g.card("image", "explore", "decided", likes("prompt 2"))
	if got := basis(prompts[:3]); got != "prompt 2" {
		t.Errorf("basis %q, want the one no card built on", got)
	}
	g.card("image", "taste", "decided", likes("prompt 2"))
	g.card("image", "taste", "decided", likes("prompt 0"))
	if got := basis(prompts[:3]); got != "prompt 1" {
		t.Errorf("basis %q, want the least used, longest ago", got)
	}
}

// unapplied is Taste turned on, but not for any area.
type unapplied struct{ domains.Taste }

func (unapplied) Applies(context.Context, *sql.Tx, int64, string) (bool, error) { return false, nil }
