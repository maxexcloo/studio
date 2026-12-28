package gallery

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// reader embeds a desert's caption as its picture, if it reads pictures, and any other text as rain,
// counting the searches.
type reader struct {
	Radiance
	blind bool
	asked int
}

func (r *reader) Embed(_ context.Context, _ string, texts []string) ([][]float64, error) {
	out := make([][]float64, len(texts))
	for i, text := range texts {
		out[i] = []float64{1, 0, 0}
		var n int
		if _, err := fmt.Sscanf(text, "Desert %d", &n); err == nil && !r.blind {
			out[i] = desert(n)
		}
	}
	if len(texts) == 1 {
		r.asked++
	}
	return out, nil
}

// desert is the nth picture of a desert, each a little different.
func desert(n int) []float64 {
	at := float64(n) * 0.03
	return []float64{0.1 + float64(n%4)*0.02, math.Cos(at), math.Sin(at)}
}

// A search by meaning lists what its words don't find, closest first, within the other filters and
// without weak matches; it is read once, and not at all while the model has no room, when the account
// hears once it has.
func TestSearchFindsByMeaning(t *testing.T) {
	t.Parallel()
	ctx, dir := t.Context(), t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	var resident atomic.Bool
	background := radiance.NewBackground(func(context.Context) (radiance.Fleet, error) {
		state := "cold"
		if resident.Load() {
			state = "resident"
		}
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "embedder", State: state}}}, nil
	}, radiance.Window{}, 6000)
	model := &reader{}
	s := New(db, nil, model, background, hub, config.Models{Embedding: "embedder"}, config.Background{Embeddings: true}, nil)
	s.unread.rest = 0
	readable := make(chan int64, 8)
	store.GalleryReadable.Observe(hub, func(account int64, _ struct{}) { readable <- account })
	waits, stop := context.WithCancel(ctx)
	told := make(chan struct{})
	go func() { s.tellReadable(waits); close(told) }()
	defer func() { stop(); <-told }()
	add := func(prompt, kind string, vector ...float32) int64 {
		item := store.Media{AccountID: a.ID}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,?,?,64,64,0,'x',?,'m',1) RETURNING id`, a.ID, kind, prompt, prompt).Scan(&item.ID)
		}); err != nil {
			t.Fatal(err)
		}
		if err := db.SaveVector(ctx, item, "embedder", vector); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	add("Rain on a window", "image", 1, 0, 0)
	near := add("Umbrellas", "image", 0.6, 0.8, 0)
	nearer := add("Wet road", "image", 0.8, 0.6, 0)
	add("Storm", "video", 0.9, 0.43, 0)
	// Most of a gallery has nothing to do with a search, though the model scores it above zero.
	for i := range 40 {
		add(fmt.Sprintf("Desert %d", i), "image", store.Unit(desert(i))...)
	}

	filter := store.GalleryFilter{Kind: "image", Search: "rain"}
	if found, pending, err := s.Described(ctx, a.ID, filter); err != nil || !pending || len(found) != 0 || model.asked != 0 {
		t.Fatalf("without room: %v %v %v, asked %d", found, pending, err, model.asked)
	}
	background.Wake()
	if len(readable) > 0 || model.asked != 0 {
		t.Fatal("told before there was room")
	}
	resident.Store(true)
	// A job ending wakes what waits; the wait may only now begin, so it is woken until it hears.
	for account := int64(0); account == 0; {
		background.Wake()
		select {
		case account = <-readable:
			if account != a.ID {
				t.Fatalf("told account %d", account)
			}
		case <-time.After(5 * time.Millisecond):
		}
	}
	for range 2 {
		if found, pending, err := s.Described(ctx, a.ID, filter); err != nil || pending || !slices.Equal(found, []int64{nearer, near}) {
			t.Fatalf("found %v, want %v: %v %v", found, []int64{nearer, near}, pending, err)
		}
	}
	if model.asked != 1 {
		t.Fatalf("read the same search %d times", model.asked)
	}
	// A model that puts text and pictures apart leaves only the words' matches.
	s = New(db, nil, &reader{blind: true}, background, hub, config.Models{Embedding: "embedder"}, config.Background{Embeddings: true}, nil)
	if found, pending, err := s.Described(ctx, a.ID, filter); err != nil || pending || len(found) != 0 {
		t.Fatalf("with a model blind to pictures: %v %v %v", found, pending, err)
	}
}
