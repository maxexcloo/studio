package generate

import (
	"database/sql"
	"math"
	"math/rand/v2"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store"
)

func TestComparisonsKeepTheirShareAndTurns(t *testing.T) {
	t.Parallel()
	// Comparisons keeps to its share of pictures, two at a time, whatever that share is.
	for _, share := range []int{0, 5, 30, 50, 100} {
		compared, all := 0, 0
		for all < 2000 {
			if comparisonDue(compared, all, share) {
				compared, all = compared+2, all+2
			} else {
				all++
			}
		}
		if got := 100 * float64(compared) / float64(all); math.Abs(got-float64(share)) > 1 {
			t.Errorf("Comparisons at %d%% made %.1f%% of pictures", share, got)
		}
	}
	turns := 0
	for n := range 100 {
		if turn(n, .25) {
			turns++
		}
	}
	if turns != 25 {
		t.Fatalf("a quarter share should take 25 of 100 turns, took %d", turns)
	}
	// Sides follow the model's grid: 16 unless its card says otherwise, 32 for Qwen-Image.
	params := map[string]any{"size": "1024x1024"}
	requests.ApplyLimits(params, wire.Project{Constraints: wire.Constraints{Aspects: []string{"landscape"}}}, "image", true, 0, capability.Set{SizeMultiple: 32})
	if params["size"] != "1248x832" {
		t.Fatalf("landscape size on a 32 grid: %v", params["size"])
	}
	// A request naming no size keeps the model's own canvas, not a megapixel.
	params = map[string]any{}
	requests.ApplyLimits(params, wire.Project{Constraints: wire.Constraints{Aspects: []string{"square"}}}, "image", true, 0, capability.Set{DefaultSize: "1536x1536"})
	if params["size"] != "1536x1536" {
		t.Fatalf("square size at the model's own canvas: %v", params["size"])
	}
}

func TestProjectThemesGiveTheWriterAndTheVideoModelTheirLines(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), ctx: ctx}
	themes, err := templates.List(ctx, db, b.account, "animate")
	if err != nil {
		t.Fatal(err)
	}
	draws := func() *rand.Rand { return rand.New(rand.NewPCG(1, 0)) }
	for _, theme := range themes {
		if theme.Modifier {
			continue // A modifier adjusts a theme and has no video line of its own.
		}
		// Pick for Me reads the same in every folder, so only its ID finds it.
		names := []string{theme.ID, theme.Instruction}
		if theme.Pick {
			names = names[:1]
		}
		direction := theme.Direction()
		if theme.Pick {
			// It is chosen as the clip is written.
			direction = theme.Instruction
		}
		for _, stored := range names {
			b.rng = draws()
			if found, err := b.theme(stored); err != nil || found.Video != theme.Video || found.Video == "" || found.Instruction != direction {
				t.Fatalf("theme %s: %+v %v", theme.ID, found, err)
			}
		}
	}
	if found, err := b.theme("animate:retired"); err != nil || found.Instruction != "" {
		t.Fatalf("a retired theme should leave the project without one: %+v %v", found, err)
	}
	if found, _ := b.theme("Write something lively."); found.Instruction != "Write something lively." || found.Video != "" {
		t.Fatalf("an unknown theme should reach only the writer: %+v", found)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'styles','slow-mo','Slow Motion','','{"kind":"animate","instruction":"Play it in slow motion.","modifier":true}',0,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, stored := range []string{"slow-mo", "Play it in slow motion."} {
		if found, err := b.theme(stored); err != nil || found.Instruction != "" || found.Video != "" {
			t.Fatalf("a modifier is no project theme: %+v %v", found, err)
		}
	}
}
