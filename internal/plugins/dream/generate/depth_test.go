package generate

import (
	"database/sql"
	"math/rand/v2"
	"path/filepath"
	"strings"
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

func TestDeckMixAndTurns(t *testing.T) {
	t.Parallel()
	p := wire.Personal{MixNew: 40, MixComparisons: 30, MixExisting: 30}
	if order := deckOrder(map[string]int{}, "image", p); strings.Join(order, ",") != "new,comparison,existing" {
		t.Fatalf("an empty deck starts with the largest share: %v", order)
	}
	if order := deckOrder(map[string]int{"new": 8, "comparison": 1, "existing": 1}, "image", p); order[0] == "new" {
		t.Fatalf("the share furthest behind goes first: %v", order)
	}
	// Videos scale comparisons down so 1 comparison in 10 cards already satisfies their share.
	if order := deckOrder(map[string]int{"new": 4, "comparison": 1, "existing": 4}, "video", p); order[0] == "comparison" {
		t.Fatalf("video comparisons should not lead once at ~10%% share: %v", order)
	}
	if order := deckOrder(map[string]int{}, "image", wire.Personal{MixExisting: 100}); strings.Join(order, ",") != "existing" {
		t.Fatalf("sources at zero are off: %v", order)
	}
	if order := deckOrder(map[string]int{}, "video", wire.Personal{MixComparisons: 100}); strings.Join(order, ",") != "comparison" {
		t.Fatalf("100%% comparison stays enabled for video: %v", order)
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
		direction, err := theme.Direction(ctx, db, b.account, "", draws())
		if err != nil {
			t.Fatal(err)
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
