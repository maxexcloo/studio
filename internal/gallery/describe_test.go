package gallery

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// reader embeds every search as the same vector, counting them.
type reader struct {
	Radiance
	asked int
}

func (r *reader) Embed(context.Context, string, []string) ([][]float64, error) {
	r.asked++
	return [][]float64{{1, 0}}, nil
}

// A search by meaning lists what its words don't find, closest first, within the other filters and
// without weak matches; it is read once, and not at all while the model has no room.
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
	fleet := radiance.Fleet{Models: []radiance.FleetModel{{ID: "embedder", State: "cold"}}}
	background := radiance.NewBackground(func(context.Context) (radiance.Fleet, error) { return fleet, nil }, radiance.Window{}, 6000)
	model := &reader{}
	s := New(db, nil, model, background, hub, config.Models{Embedding: "embedder"}, config.Background{Embeddings: true}, nil)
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
	add("Rain on a window", "image", 1, 0)
	near := add("Umbrellas", "image", 0.6, 0.8)
	nearer := add("Wet road", "image", 0.8, 0.6)
	add("Storm", "video", 0.9, 0.43)
	// Most of a gallery has nothing to do with a search, though the model scores it above zero.
	for i := range 12 {
		add(fmt.Sprintf("Desert %d", i), "image", 0.1+float32(i%4)*0.02, 0.99)
	}

	filter := store.GalleryFilter{Kind: "image", Search: "rain"}
	if found, pending, err := s.Described(ctx, a.ID, filter); err != nil || !pending || len(found) != 0 || model.asked != 0 {
		t.Fatalf("without room: %v %v %v, asked %d", found, pending, err, model.asked)
	}
	fleet.Models[0].State = "resident"
	for range 2 {
		if found, pending, err := s.Described(ctx, a.ID, filter); err != nil || pending || !slices.Equal(found, []int64{nearer, near}) {
			t.Fatalf("found %v, want %v: %v %v", found, []int64{nearer, near}, pending, err)
		}
	}
	if model.asked != 1 {
		t.Fatalf("read the same search %d times", model.asked)
	}
}
