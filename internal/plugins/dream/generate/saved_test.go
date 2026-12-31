package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/upkeep"
)

type savedWorld struct {
	dreamtest.Shelf
	s    *Service
	a    accounts.Account
	sent *[]string
	item plugin.Saved
	err  error
}

// savedWorldOf is a Dream whose text and vision model answers with replies, and whose Civitai says item.
func savedWorldOf(t *testing.T, item plugin.Saved, replies ...string) *savedWorld {
	services, a, sent := dreamtest.FakeChat(t, "resident", replies...)
	files, err := media.New(t.TempDir(), services.Store, events.New())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { files.Close() })
	w := &savedWorld{Shelf: dreamtest.Shelf{T: t, DB: services.Store, A: a}, a: a, sent: sent, item: item}
	services.Media, services.Background = files, upkeep.New(func(context.Context) (radiance.Fleet, error) {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "writer", State: "resident"}}}, nil
	}, upkeep.Window{}, 6000)
	services.Models.Vision = "writer"
	services.Publish = func(int64, string, any) error { return nil }
	services.Saves = map[string]plugin.SavedReader{"civitai": func(context.Context, accounts.Account, string) (plugin.Saved, error) { return w.item, w.err }}
	services.Queue = queue.New(t.Context(), services.Store, nil, nil, map[string]queue.Provider{"video": idle{}, "image": idle{}})
	services.Context = t.Context()
	w.s = New(&core.Service{Services: services, Scheduler: core.NewScheduler()})
	return w
}

func (w *savedWorld) card(kind string, recreate bool, more map[string]any) wire.Card {
	c := wire.WithInputs(wire.Card{Kind: kind, Members: 1, Source: "saved", Provider: provenance.ProviderRadiance}, wire.Inputs{Saved: &wire.SavedInput{Site: "civitai", Key: "1", Kind: kind, Recreate: recreate}})
	row := map[string]any{"prompt": "", "inputs": string(c.Inputs)}
	for k, v := range more {
		row[k] = v
	}
	c.ID = w.Card(kind, "saved", "pending", row)
	if id, ok := row["source_id"].(int64); ok {
		c.SourceID = &id
	}
	return c
}

func (w *savedWorld) write(c *wire.Card, models SavedModels) (wire.Inputs, error) {
	w.T.Helper()
	models.Seconds, models.LongClips = 5, "off"
	err := w.s.WriteSaved(w.T.Context(), w.a, c, models, learn.Leaning{})
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	return in, err
}

func still(looks *atomic.Int32) plugin.Picture {
	return plugin.Picture{Key: "still", Fetch: func(context.Context) (io.ReadCloser, error) {
		looks.Add(1)
		return os.Open("../../../radiancefake/testdata/image.png")
	}}
}

func TestARecreationFollowsTheSavedPromptWithItsLoRA(t *testing.T) {
	t.Parallel()
	w := savedWorldOf(t, plugin.Saved{Kind: "image", Prompt: "a heron in ink wash <lora:ink:0.8>", Shape: 1.5, LoRAs: []string{"ink"}},
		`{"prompt":"Ink wash painting of a heron.","title":"Ink Heron","loras":["ink"]}`)
	c := w.card("image", true, nil)
	in, err := w.write(&c, SavedModels{Models: []string{"plain", "inked"}, Catalogue: map[string][]string{"inked": {"ink"}},
		Cards: map[string]capability.Set{"inked": {DefaultSize: "1024x1024", SizeMultiple: 16}}})
	if err != nil {
		t.Fatal(err)
	}
	size, _ := in.Params["size"].(string)
	width, height := radiance.Size(size)
	if in.Model != "inked" || c.Prompt != "Ink wash painting of a heron." || in.Title != "Ink Heron" || width <= height ||
		!slices.Equal(learn.Names(learn.StackOf(in.Params["loras"])), []string{"ink"}) || c.Reason != "Recreating an image you saved from Civitai" {
		t.Fatalf("wrote %q for %q as %+v because %q", c.Prompt, in.Model, in.Params, c.Reason)
	}
	if len(*w.sent) != 1 || strings.Contains((*w.sent)[0], "<lora") || !strings.Contains((*w.sent)[0], "a heron in ink wash") {
		t.Fatalf("sent %q", *w.sent)
	}
	// Written, it is kept for a retry, which writes nothing again.
	var kept string
	w.Read(func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT prompt FROM dream_cards WHERE id=?", c.ID).Scan(&kept)
	})
	if _, err := w.write(&c, SavedModels{Models: []string{"inked"}}); err != nil || kept != c.Prompt || len(*w.sent) != 1 {
		t.Fatalf("kept %q after %d calls, %v", kept, len(*w.sent), err)
	}
}

func TestASavedClipIsMadeFromTextAlone(t *testing.T) {
	t.Parallel()
	for _, recreate := range []bool{true, false} {
		w := savedWorldOf(t, plugin.Saved{Kind: "video", Prompt: "a lantern sways"}, dreamtest.H3Reply)
		source := w.Image("a lantern sways", map[string]any{"kind": "video", "mime": "video/mp4", "origin": "civitai"})
		c := w.card("video", recreate, map[string]any{"source_id": source})
		in, err := w.write(&c, SavedModels{Models: []string{"h3"}})
		if err != nil {
			t.Fatal(err)
		}
		if len(in.Ideas) != 1 || (in.Ideas[0].Prompt == "a lantern sways") != recreate || len(in.References) != 0 {
			t.Fatalf("recreate %v: made from %+v with %v", recreate, in.Ideas, in.References)
		}
		if strings.Contains(strings.Join(*w.sent, ""), "data:image") {
			t.Fatal("a writer was shown the clip")
		}
		jobs, err := w.s.MakeJobs(t.Context(), w.a, c, []string{"h3"}, nil, nil, 5, learn.Leaning{})
		if err != nil || len(jobs) != 1 || len(jobs[0].References) != 0 || jobs[0].Action != "" {
			t.Fatalf("jobs %+v, %v", jobs, err)
		}
	}
}

func TestVisionLooksOnceAtASaveNothingDescribes(t *testing.T) {
	t.Parallel()
	var looks atomic.Int32
	w := savedWorldOf(t, plugin.Saved{Kind: "image", Title: "Morning", Picture: still(&looks)}, "A heron stands in reeds.", "not json", "not json", dreamtest.Written("A heron among reeds."))
	c := w.card("image", true, nil)
	models := SavedModels{Models: []string{"plain"}}
	if _, err := w.write(&c, models); err != ErrLooking {
		t.Fatalf("a card nothing describes should wait for a look: %v", err)
	}
	for deadline := time.Now().Add(10 * time.Second); w.s.Looking(c.ID); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("still looking")
		}
	}
	// As the next step reads it.
	w.Read(func(ctx context.Context, tx *sql.Tx) error {
		var inputs []byte
		err := tx.QueryRowContext(ctx, "SELECT inputs FROM dream_cards WHERE id=?", c.ID).Scan(&inputs)
		c.Inputs = inputs
		return err
	})
	if in, err := w.write(&c, models); err == nil || in.Saved.Seen != "A heron stands in reeds." {
		t.Fatalf("a failed writer keeps what was seen: %+v, %v", in.Saved, err)
	}
	in, err := w.write(&c, models)
	if err != nil || c.Prompt != "A heron among reeds." || !in.Saved.Recreate || looks.Load() != 1 {
		t.Fatalf("wrote %q after %d looks, %v", c.Prompt, looks.Load(), err)
	}
	if last := (*w.sent)[len(*w.sent)-1]; !strings.Contains(last, "A heron stands in reeds.") || strings.Contains(last, "data:image") {
		t.Fatalf("sent %q", last)
	}
}

// Recreating a saved item loads its LoRA whenever that was last used; one only drawn on leaves it to rest.
func TestOnlyARecreationBringsALoRAThatRests(t *testing.T) {
	t.Parallel()
	w := savedWorldOf(t, plugin.Saved{})
	w.Card("image", "explore", "decided", map[string]any{"inputs": `{"params":{"loras":[{"name":"ink","weight":1}]}}`})
	models := SavedModels{Models: []string{"inked"}, Catalogue: map[string][]string{"inked": {"ink"}}}
	for _, recreate := range []bool{true, false} {
		w.Read(func(ctx context.Context, tx *sql.Tx) error {
			_, offered, _, err := w.s.savedModel(ctx, tx, w.a, "image", []string{"ink"}, recreate, models, learn.Leaning{}, dreamtest.Seeded())
			if (len(offered) == 1) != recreate {
				t.Errorf("recreating %v offers %v", recreate, offered)
			}
			return err
		})
	}
}

// Studio stopping waits for a look at a saved item to end, before the store it writes to closes.
func TestStoppingWaitsForALookAtASave(t *testing.T) {
	t.Parallel()
	looking := make(chan struct{})
	var ended atomic.Bool
	w := savedWorldOf(t, plugin.Saved{Kind: "image", Title: "Morning", Picture: plugin.Picture{Key: "still", Fetch: func(ctx context.Context) (io.ReadCloser, error) {
		close(looking)
		<-ctx.Done()
		// Long enough to show a stop that doesn't wait.
		time.Sleep(50 * time.Millisecond)
		ended.Store(true)
		return nil, ctx.Err()
	}}})
	ctx, stop := context.WithCancel(t.Context())
	w.s.Context = ctx
	c := w.card("image", true, nil)
	if _, err := w.write(&c, SavedModels{Models: []string{"plain"}}); err != ErrLooking {
		t.Fatal(err)
	}
	<-looking
	stop()
	w.s.Shutdown(ctx)
	if !ended.Load() {
		t.Error("Studio stopped while Dream was still looking")
	}
}

func TestASaveFallsBackToItsTitleOrIsGone(t *testing.T) {
	t.Parallel()
	w := savedWorldOf(t, plugin.Saved{Kind: "image", Title: "Heron at dawn"}, dreamtest.Written("A new bird."))
	c := w.card("image", true, nil)
	in, err := w.write(&c, SavedModels{Models: []string{"plain"}})
	if err != nil || in.Saved.Recreate || c.Reason != "Inspired by an image you saved from Civitai" {
		t.Fatalf("a title alone inspires: %+v %q, %v", in.Saved, c.Reason, err)
	}
	w.item = plugin.Saved{Kind: "image"}
	c = w.card("image", true, nil)
	if _, err := w.write(&c, SavedModels{Models: []string{"plain"}}); err != ErrGone {
		t.Fatalf("nothing known: %v", err)
	}
	// Its site away, an import still says what it was.
	w.err = sql.ErrNoRows
	c = w.card("image", true, map[string]any{"source_id": w.Image("", map[string]any{"origin": "civitai", "caption": "a heron at dawn"})})
	if in, err := w.write(&c, SavedModels{Models: []string{"plain"}}); err != nil || !in.Saved.Recreate {
		t.Fatalf("an import's caption: %+v, %v", in.Saved, err)
	}
}

// An import from a site Dream learns from starts an animation without a like, once: not when a card was
// already made from it.
func TestImportsStartWorkWhereDreamLearnsFromTheirSite(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	id := g.Image("", map[string]any{"origin": "reddit", "caption": "a heron"})
	g.Card("image", "saved", "ready", map[string]any{"source_id": g.Image("", map[string]any{"origin": "reddit", "caption": "a used heron"})})
	for _, c := range []struct {
		sites []string
		want  int
	}{{nil, 0}, {[]string{"civitai"}, 0}, {[]string{"reddit"}, 1}} {
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			bases, err := learn.LikedBases(ctx, tx, g.A.ID, 20, c.sites...)
			if len(bases) != c.want || c.want > 0 && (bases[0].Standing != "saved" || bases[0].ID != id) {
				t.Errorf("from %v: %+v", c.sites, bases)
			}
			return err
		})
	}
}
