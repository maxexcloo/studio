package worker

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

type savedFixture struct {
	dreamtest.Shelf
	s *Service
	a accounts.Account
	// off are the plugins turned off.
	off map[string]bool
}

func newSavedFixture(t *testing.T, settings string, paused int) *savedFixture {
	db, a := dreamtest.ScreenStore(t)
	f := &savedFixture{Shelf: dreamtest.Shelf{T: t, DB: db, A: a}, a: a, off: map[string]bool{}}
	f.Exec("INSERT INTO dream_accounts(account_id,paused,status,error,settings) VALUES (?,?,'learning','',?)", a.ID, paused, settings)
	f.s = New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Context: t.Context(),
		Enabled: func(id string) bool { return !f.off[id] }, ImageLimit: 10, VideoLimit: 10, UnseenLimit: 1000,
		ReadModels: func(context.Context) ([]models.DreamModel, error) {
			return []models.DreamModel{{ID: "picture", Kind: "image"}, {ID: "clip", Kind: "video"}}, nil
		}, Scheduler: core.NewScheduler()})
	return f
}

func (f *savedFixture) save(site string, removed bool, items ...plugin.Save) {
	f.s.SavesChanged(f.a.ID, plugin.Saves{Site: site, Items: items, Removed: removed})
}

// cards are the saved cards by status, each its kind, key and whether it recreates.
func (f *savedFixture) cards(status string) (out []string) {
	f.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = core.Column(ctx, tx, `SELECT kind||' '||(inputs->>'$.saved.key')||iif(inputs->>'$.saved.recreate',' recreate','') FROM dream_cards
			WHERE source='saved' AND status=? ORDER BY id`, status)
		return err
	})
	return out
}

func TestSavesQueueOneCardEach(t *testing.T) {
	t.Parallel()
	f := newSavedFixture(t, "{}", 0)
	media := f.Image("a heron", map[string]any{"origin": "civitai"})
	f.save("civitai", false, plugin.Save{Key: "2", Kind: "video"}, plugin.Save{Key: "1", Kind: "image"})
	// Imported after it was liked, it is the same card, which then knows its import.
	f.save("civitai", false, plugin.Save{Key: "1", Kind: "image", MediaID: media})
	f.save("reddit", false, plugin.Save{Key: "1", Kind: "image"})
	if got, want := f.cards("pending"), []string{"image 1 recreate", "video 2", "image 1 recreate"}; !slices.Equal(got, want) {
		t.Fatalf("queued %q, want %q", got, want)
	}
	var reasons []string
	var source int64
	f.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
		if reasons, err = core.Column(ctx, tx, "SELECT reason FROM dream_cards ORDER BY id"); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT source_id FROM dream_cards ORDER BY id LIMIT 1").Scan(&source)
	})
	if want := []string{"Recreating an image you saved from Civitai", "Inspired by a video you saved from Civitai", "Recreating an image you saved from Reddit"}; !slices.Equal(reasons, want) || source != media {
		t.Fatalf("reasons %q from %d", reasons, source)
	}
	f.save("civitai", true, plugin.Save{Key: "1"})
	if got := f.cards("withdrawn"); !slices.Equal(got, []string{"image 1 recreate"}) {
		t.Fatalf("unliking withdrew %q", got)
	}
	// Liked again it waits again.
	f.save("civitai", false, plugin.Save{Key: "1", Kind: "image"})
	if got := f.cards("pending"); len(got) != 3 {
		t.Fatalf("waiting %q", got)
	}
}

func TestSavesQueueOnlyWhereDreamLearnsAndMakes(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		settings string
		change   func(*savedFixture)
		want     int
	}{
		"on":                 {"{}", func(*savedFixture) {}, 2},
		"off in Learn From":  {`{"learnCivitai":false}`, func(*savedFixture) {}, 0},
		"plugin off":         {"{}", func(f *savedFixture) { f.off["civitai"] = true }, 0},
		"no videos":          {"{}", func(f *savedFixture) { f.s.VideoLimit = 0 }, 1},
		"Dream turned off":   {"{}", func(f *savedFixture) { f.s.Settings.Override = "off" }, 0},
		"Dream never set up": {"{}", func(f *savedFixture) { f.Exec("DELETE FROM dream_accounts") }, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newSavedFixture(t, c.settings, 0)
			c.change(f)
			f.save("civitai", false, plugin.Save{Key: "1", Kind: "image"}, plugin.Save{Key: "2", Kind: "video"})
			if got := f.cards("pending"); len(got) != c.want {
				t.Fatalf("queued %q, want %d", got, c.want)
			}
		})
	}
}

func TestSavingManyKeepsTheLatest(t *testing.T) {
	t.Parallel()
	f := newSavedFixture(t, "{}", 0)
	var items []plugin.Save
	for i := range savedWaiting + 5 {
		items = append(items, plugin.Save{Key: fmt.Sprint(i), Kind: "image"})
	}
	f.save("civitai", false, items...)
	waiting := f.cards("pending")
	if len(waiting) != savedWaiting || waiting[len(waiting)-1][:len("image 0")] != "image 0" || len(f.cards("withdrawn")) != 5 {
		t.Fatalf("%d wait, the last %q", len(waiting), waiting[len(waiting)-1])
	}
}

// A saved card leaves once its site is off, or its import was deleted or disliked, even while paused.
func TestStaleSavedCardsAreWithdrawn(t *testing.T) {
	t.Parallel()
	f := newSavedFixture(t, `{"learnReddit":true}`, 1)
	hidden := f.Image("a", map[string]any{"origin": "civitai"})
	deleted := f.Image("b", map[string]any{"origin": "civitai"})
	f.save("civitai", false, plugin.Save{Key: "1", Kind: "image", MediaID: hidden}, plugin.Save{Key: "2", Kind: "image", MediaID: deleted}, plugin.Save{Key: "3", Kind: "image"})
	f.save("reddit", false, plugin.Save{Key: "post", Kind: "image"})
	f.Exec("UPDATE media SET verdict='hide' WHERE id=?", hidden)
	f.Exec("UPDATE media SET deleted_at=1 WHERE id=?", deleted)
	f.off["reddit"] = true
	if err := f.s.step(t.Context(), f.a.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.cards("pending"); len(got) != 1 || got[0][:len("image 3")] != "image 3" {
		t.Fatalf("still waiting: %q", got)
	}
}

// Love and saved cards share one lane, by turns, and leave the rest to the mix.
func TestSavedCardsTakeTurnsWithLove(t *testing.T) {
	t.Parallel()
	f := newSavedFixture(t, "{}", 0)
	made := func(source string) {
		card := f.Card("image", source, "ready", nil)
		job := f.Add("jobs", map[string]any{"kind": "image", "model": "m", "request": "{}", "status": "done", "created_at": 0, "updated_at": 0})
		f.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job)
	}
	for range 25 {
		f.Card("image", "saved", "pending", map[string]any{"inputs": `{"saved":{"site":"civitai","key":"1","kind":"image"}}`})
	}
	f.Card("image", "love", "pending", nil)
	f.Card("image", "taste", "pending", nil)
	read := func() snapshot {
		t.Helper()
		v, err := f.s.read(t.Context(), f.a)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	v := read()
	if v.pending[0].Source != "love" || !slices.ContainsFunc(v.pending, func(c wire.Card) bool { return c.Source == "taste" }) || v.loved["image"] {
		t.Fatalf("love first, beside the mix: %+v", v.pending[0])
	}
	made("love")
	if v = read(); v.pending[0].Source != "saved" || !v.loved["image"] {
		t.Fatalf("after love a saved card is next, held: %q, %v", v.pending[0].Source, v.loved)
	}
	made("saved")
	if v = read(); v.pending[0].Source != "love" || !v.loved["image"] {
		t.Fatalf("after saved, love: %q, %v", v.pending[0].Source, v.loved)
	}
}
