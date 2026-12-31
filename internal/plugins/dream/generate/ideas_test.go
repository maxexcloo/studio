package generate

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"math/rand/v2"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestNewIdeasVaryTheirShapeWithinTaste(t *testing.T) {
	t.Parallel()
	b := builder{kind: "image", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": {Width: 1024, Height: 1024}},
		steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "landscape", Never: true}}}}}
	shapeOf := func() any {
		params := map[string]any{}
		b.aspect("m", params)
		return cmp.Or(params["size"], params["target"])
	}
	seen := map[any]bool{}
	for range 50 {
		seen[shapeOf()] = true
	}
	if !seen[nil] || !seen["832x1248"] || len(seen) != 2 {
		t.Fatalf("new ideas should keep the model's shape or go portrait, never landscape: %v", seen)
	}
	b.provider = provenance.ProviderCloud
	if got := shapeOf(); got != nil {
		t.Fatalf("cloud ideas keep their own shape: %v", got)
	}

	// A clip leans to the orientations Taste learnt the person likes, drawn among their aspects.
	b = builder{kind: "video", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": {Width: 1344, Height: 768}},
		steering: taste.Steering{On: true, Shapes: map[string]float64{"portrait": 8.75, "landscape": 1}}}
	counts := map[string]int{}
	for range 1000 {
		params := map[string]any{}
		b.aspect("m", params)
		target, _ := params["target"].(map[string]string)
		counts[cmp.Or(target["aspect_ratio"], "own")]++
	}
	if counts["4:5"]+counts["2:3"]+counts["3:4"]+counts["9:16"] < 750 || counts["9:16"] == 0 || counts["1:1"] > 0 {
		t.Fatalf("clips should be mostly portrait, of each portrait aspect, and never square: %v", counts)
	}

	// A liked orientation draws among its aspects; one never wanted is left out.
	b = builder{kind: "image", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": {Width: 1024, Height: 1024}},
		steering: taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "landscape"}}},
			Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "portrait", Never: true}}}}}
	seen = map[any]bool{}
	for range 200 {
		seen[shapeOf()] = true
	}
	if !seen["1360x768"] || !seen["1248x832"] || !seen["1168x880"] || len(seen) != 4 {
		t.Fatalf("a liked landscape should draw 16:9, 3:2 and 4:3 beside the model's own square, never portrait: %v", seen)
	}
}

func TestNewIdeasTakeTheResolutionTasteLeansTo(t *testing.T) {
	t.Parallel()
	steered := func(kind string, own requests.Shape, limit int, refs ...taste.Ref) map[int]int {
		likes, never := taste.Side{}, taste.Side{}
		for _, r := range refs {
			if r.Never {
				never.Refs = append(never.Refs, r)
			} else {
				likes.Refs = append(likes.Refs, r)
			}
		}
		b := builder{kind: kind, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": own},
			cards:    map[string]capability.Set{"m": {MaxPixels: limit}},
			steering: taste.Steering{On: true, Likes: likes, Never: never}}
		out := map[int]int{}
		for range 100 {
			out[b.resolution("m", float64(own.Width)/float64(own.Height))]++
		}
		return out
	}
	square := requests.Shape{Width: 1024, Height: 1024}
	if got := steered("image", square, 0); len(got) != 1 || got[1024*1024] != 100 {
		t.Fatalf("without a leaning an idea keeps the model's own pixels: %v", got)
	}
	if got := steered("image", square, 0, taste.Ref{Kind: "resolutions", ID: "1.5k-2k"}); len(got) != 1 || got[4.2e6] != 100 {
		t.Fatalf("a liked 1.5K–2K should be taken where the model offers it: %v", got)
	}
	if got := steered("image", square, 2.2e6, taste.Ref{Kind: "resolutions", ID: "1.5k-2k"}); len(got) != 1 || got[1024*1024] != 100 {
		t.Fatalf("a liked resolution past the model's limit isn't offered: %v", got)
	}
	if got := steered("image", requests.Shape{Width: 1536, Height: 1536}, 0, taste.Ref{Kind: "resolutions", ID: "up-to-1k"}); len(got) != 1 || got[1536*1536] != 100 {
		t.Fatalf("an image model never goes below its own size: %v", got)
	}
	if got := steered("image", square, 0, taste.Ref{Kind: "resolutions", ID: "up-to-1k", Never: true}); got[2.1e6] == 0 || got[4.2e6] == 0 || got[1024*1024] > 0 {
		t.Fatalf("a model's own resolution never wanted should give way to the others it offers: %v", got)
	}
	if got := steered("video", requests.Shape{Width: 1280, Height: 720}, 0, taste.Ref{Kind: "resolutions", ID: "up-to-1k"}); len(got) != 1 || got[0.41e6] != 100 {
		t.Fatalf("a liked Up to 1K should be taken by a 720p video model: %v", got)
	}

	// The resolution sets an image's size at the drawn aspect.
	b := builder{kind: "image", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": square},
		steering: taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "resolutions", ID: "1.5k-2k"}}},
			Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "landscape", Never: true}, {Kind: "shapes", ID: "portrait", Never: true}}}}}
	params := map[string]any{}
	b.aspect("m", params)
	if params["size"] != "2048x2048" {
		t.Fatalf("a liked 1.5K–2K square should size the idea at 2048x2048: %v", params)
	}
}

func TestNewIdeasTakeTurnsOnCloudModels(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var steering taste.Steering
	idea := func(count int) (wire.Card, wire.Inputs, writer.Writing) {
		t.Helper()
		var c wire.Card
		var draft writer.Writing
		err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
				models: []string{"plain", "editor"}, cloud: []string{"grok-imagine-image"}, count: count, draft: &draft, rng: dreamtest.Seeded(), steering: steering,
				cards: map[string]capability.Set{"editor": {Edit: true, References: 2}}}
			var err error
			c, err = b.idea()
			b.finish(&c)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		return c, in, draft
	}
	if c, in, _ := idea(9); c.Provider != provenance.ProviderCloud || in.Model != "grok-imagine-image" || in.Params["size"] != nil {
		t.Fatalf("one new idea in ten should run on a cloud model: %+v %+v", c, in)
	}
	if c, in, _ := idea(0); c.Provider != provenance.ProviderRadiance || in.Model == "grok-imagine-image" {
		t.Fatalf("other ideas stay on Radiance: %+v %+v", c, in)
	}
	steering = taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "local"}}}}
	if c, _, _ := idea(9); c.Provider == provenance.ProviderCloud {
		t.Fatalf("Taste leaning to local results should keep ideas on Radiance: %+v", c)
	}
	steering = taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "cloud"}}}}
	cloud := 0
	for count := range 10 {
		if c, _, _ := idea(count); c.Provider == provenance.ProviderCloud {
			cloud++
		}
	}
	if cloud != 3 {
		t.Fatalf("Taste leaning to cloud results should take three turns in ten on a cloud model, took %d", cloud)
	}
}

// A taste idea is made as its basis was, so it looks like what they made: the basis's model and size,
// whatever the mix or the writer would choose.
func TestTasteIdeasKeepTheirBasisModelAndSize(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings)
			VALUES (?,'image','a.png',832,1248,0,'image/png','a harbour at dusk','theirs',1,'star',?) RETURNING id`, a.ID,
			`{"size":"832x1248","loras":[{"name":"grain","strength":0.6},{"name":"gone","strength":1}]}`).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	var c wire.Card
	var draft writer.Writing
	err := db.Read(ctx, func(tx *sql.Tx) error {
		// Count 1 is a turn that neither explores nor goes to a cloud model.
		b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
			models: []string{"other", "theirs"}, count: 1, draft: &draft, rng: dreamtest.Seeded(), steering: taste.Steering{On: true},
			prompts: []taste.Liked{{ID: id, Prompt: "a harbour at dusk"}}, catalogue: map[string][]string{"theirs": {"grain"}},
			shapes: map[string]requests.Shape{"other": {Width: 1024, Height: 1024}, "theirs": {Width: 1024, Height: 1024}}}
		var err error
		c, err = b.idea()
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.Source != "taste" || in.Model != "theirs" || in.Params["size"] != "832x1248" || in.Params["loras"] != nil || !draft.Sized {
		t.Fatalf("a taste idea should keep its basis's model and size: %+v %+v", c, in)
	}
}

// A clip offers its video model's compatible LoRAs to the motion writer instead of blindly bolting
// them onto an existing image: the favoured LoRA is offered at its strength, and edit LoRAs never.
func TestClipsTakeTheirModelsFavouredLoRAs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','still',0,'star')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	k := loras.LoRAs{"motion": {Strength: .6, StrengthRange: []float64{.4, .8}}, "widen": {Role: loras.RoleEdit}}
	var offered [][]wire.LoRA
	for i := range 20 {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{tx: tx, ctx: ctx, account: a, kind: "video", models: []string{"clip"}, steering: taste.Steering{On: true},
				cards: map[string]capability.Set{"clip": {StartFrame: true}}, rng: rand.New(rand.NewPCG(uint64(i), 3)), mix: learn.Mix{Turns: learn.Turns{Plain: 2}},
				catalogue: learn.Suited(map[string][]string{"clip": {"motion", "widen"}}, k)}
			b.learnt.LoRAs, b.learnt.Scores = k, map[string]float64{"lora:motion": 1, "lora:widen": .5}
			c, err := b.animate()
			var in wire.Inputs
			_ = json.Unmarshal(c.Inputs, &in)
			if len(learn.StackOf(in.Params["loras"])) != 0 {
				t.Errorf("animate should offer LoRAs to the motion writer rather than force-attaching them: %v", in.Params["loras"])
			}
			offered = append(offered, c.Clip.Offered)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, stack := range offered {
		if len(stack) != 1 || stack[0] != (wire.LoRA{Name: "motion", Weight: .6}) {
			t.Fatalf("clips should offer the favoured LoRA at its strength and never the edit one: %v", offered)
		}
	}
}

// A clip's writer is offered LoRAs when its turn comes, but never one liked poorly or ruled out.
func TestClipsOfferTheLoRAsInLine(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','still',0,'star')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for plain, want := range map[int][]string{1: {}, 2: {"good", "new"}} {
		m := learn.Mix{Judged: map[string]learn.Tally{"lora:good": {Liked: 8, Total: 10}, "lora:poor": {Liked: 2, Total: 20}}, Turns: learn.Turns{Plain: plain},
			Lean: learn.Leaning{Steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "loras", ID: "avoided", Never: true}}}}}}
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{tx: tx, ctx: ctx, account: a, kind: "video", models: []string{"clip"}, steering: taste.Steering{On: true},
				cards: map[string]capability.Set{"clip": {StartFrame: true}}, rng: dreamtest.Seeded(), mix: m,
				catalogue: map[string][]string{"clip": {"new", "good", "poor", "avoided"}}}
			c, err := b.animate()
			got := learn.Names(c.Clip.Offered)
			slices.Sort(got)
			if !slices.Equal(got, want) {
				t.Errorf("after %d plain clips the writer was offered %v, want %v", plain, got, want)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestMakeJobsFiltersTextOnlyVideoModelsForStartFrameCards(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Queue: queue.New(ctx, db, nil, nil, nil)})
	var cardID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
			VALUES (?,'single','video','pending','a lantern sways','fixture',0,'animate','{"model":"t2v-only","referenceIds":[1]}') RETURNING id`, a.ID).Scan(&cardID)
	}); err != nil {
		t.Fatal(err)
	}
	c := wire.Card{ID: cardID, Kind: "video", Provider: provenance.ProviderRadiance, Members: 1, Source: "animate", Prompt: "a lantern sways",
		Inputs: json.RawMessage(`{"model":"t2v-only","referenceIds":[1]}`)}
	cards := map[string]capability.Set{
		"t2v-only": {Kind: "video", StartFrame: false},
		"i2v":      {Kind: "video", StartFrame: true},
	}
	if _, err := s.MakeJobs(ctx, a, c, []string{"t2v-only"}, nil, cards, 5, learn.Leaning{}); err != ErrLimits {
		t.Fatalf("start-frame video with only t2v model should return errLimits, got %v", err)
	}
	jobs, err := s.MakeJobs(ctx, a, c, []string{"t2v-only", "i2v"}, nil, cards, 5, learn.Leaning{})
	if err != nil || len(jobs) != 1 || jobs[0].Model != "i2v" {
		t.Fatalf("expected fallback to i2v model, got jobs=%+v err=%v", jobs, err)
	}
}

// An idea whose model has gone since it was written says it switched, and its prompt is adapted to the new one;
// one that keeps its model says nothing.
func TestAnIdeaWhoseModelWentIsAdaptedAndSaysSo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Queue: queue.New(ctx, db, nil, nil, nil)})
	a.Access.Features = map[string]bool{"promptAssistant": true}
	c := wire.Card{Kind: "image", Provider: provenance.ProviderRadiance, Members: 1, Source: "taste", Prompt: "a lantern sways",
		Inputs: json.RawMessage(`{"model":"painter","writer":"scribe"}`)}
	c.ID = dreamtest.Shelf{T: t, DB: db, A: a}.Card("image", "taste", "pending", map[string]any{"prompt": c.Prompt, "inputs": string(c.Inputs)})
	for _, model := range []string{"painter", "drafter"} {
		made, err := s.MakeJobs(ctx, a, c, []string{model}, nil, nil, 5, learn.Leaning{})
		if err != nil || len(made) != 1 || made[0].Model != model {
			t.Fatalf("made %+v on %s: %v", made, model, err)
		}
		job := made[0]
		last := job.History[len(job.History)-1]
		if model == "painter" {
			if job.Enhance != "" || job.Fallback != "" || last.Step == provenance.StepSwitched {
				t.Errorf("a card that keeps its model says %q, enhanced %q: %+v", job.Fallback, job.Enhance, job.History)
			}
		} else if job.Enhance != settings.EnhanceGuides || last.Step != provenance.StepSwitched || last.From != "painter" || job.Fallback == "" {
			t.Errorf("a card whose model went says %q, enhanced %q: %+v", job.Fallback, job.Enhance, job.History)
		}
	}
}

// A clip animates an older liked image when Taste rules out all the latest ones.
func TestAnimateReachesPastImagesTasteRulesOut(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 30 {
			prompt := "a clown in fog"
			if i == 0 {
				prompt = "a lantern in fog"
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',0,'star')`, a.ID, prompt); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var c wire.Card
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "video", provider: provenance.ProviderRadiance, models: []string{"h3"},
			cards: map[string]capability.Set{"h3": {StartFrame: true}}, rng: dreamtest.Seeded(),
			steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clown", Never: true}}}}}.idea()
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if c.Source != "animate" || c.Prompt != "a lantern in fog" {
		t.Fatalf("a new clip should animate the liked image Taste allows: %+v", c)
	}
}

// A project's idea runs on its recipe, LoRAs and all, or as usual where a LoRA the recipe needs
// isn't there to load.
func TestProjectIdeasRunOnTheirRecipe(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	steps := int64(8)
	if _, err := db.Settings.SaveRecipe(ctx, a.ID, settings.Recipe{Name: "Ink", Kind: "image", Model: "theirs",
		Settings: provenance.Settings{Size: "832x1248", Steps: &steps, LoRAs: []provenance.LoRA{{Name: "grain", Strength: 0.6}}}}); err != nil {
		t.Fatal(err)
	}
	for _, listed := range [][]string{{"grain"}, nil} {
		var c wire.Card
		var draft writer.Writing
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			b := builder{s: New(&core.Service{Store: db}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
				models: []string{"theirs"}, draft: &draft, rng: dreamtest.Seeded(), listed: map[string][]string{"theirs": listed}}
			c, err = b.projectIdea(wire.Project{Name: "Reef", Brief: wire.Brief{Description: "a reef"}, Constraints: wire.Constraints{Recipes: []string{"ink"}}})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if listed == nil {
			if in.Params != nil || draft.Sized {
				t.Fatalf("a recipe without its LoRA should be left alone: %+v", in)
			}
			continue
		}
		if stack := learn.StackOf(in.Params["loras"]); in.Model != "theirs" || in.Params["size"] != "832x1248" || in.Params["num_inference_steps"] != 8.0 ||
			!slices.Equal(stack, []wire.LoRA{{Name: "grain", Weight: 0.6}}) || !draft.Sized {
			t.Fatalf("the idea should run on the recipe: %+v", in)
		}
	}
}

// A project's preferred LoRAs take turns on its every card, those that fit it: one just used comes back only once the
// others had their turn. With none preferred, any it allows is offered as on other cards.
func TestAProjectsLoRAsTakeTurns(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	prefers := func(names ...string) wire.Project { return wire.Project{Brief: wire.Brief{LoRAs: names}} }
	for name, c := range map[string]struct {
		project         wire.Project
		turns           learn.Turns
		loaded, offered []string
	}{
		"the first at first": {prefers("ink", "haze"), learn.Turns{}, []string{"ink"}, nil},
		"then the next":      {prefers("ink", "haze"), learn.Turns{Offered: map[string]int{"ink": 0}, Loaded: map[string]int{"ink": 0}}, []string{"haze"}, nil},
		"and round again":    {prefers("ink", "haze"), learn.Turns{Offered: map[string]int{"ink": 1, "haze": 0}, Loaded: map[string]int{"ink": 1, "haze": 0}}, []string{"ink"}, nil},
		"a single one":       {prefers("ink"), learn.Turns{Offered: map[string]int{"ink": 0}, Loaded: map[string]int{"ink": 0}}, []string{"ink"}, nil},
		"not on this model":  {prefers("gone", "haze"), learn.Turns{}, []string{"haze"}, nil},
		"none preferred":     {wire.Project{Constraints: wire.Constraints{LoRAs: []string{"grain"}}}, learn.Turns{Plain: 5}, nil, []string{"grain"}},
		"none allowed":       {wire.Project{Brief: wire.Brief{LoRAs: []string{"ink"}}, Constraints: wire.Constraints{NoLoRAs: true}}, learn.Turns{Plain: 5}, nil, nil},
	} {
		var draft writer.Writing
		var card wire.Card
		g.Read(func(ctx context.Context, tx *sql.Tx) (err error) {
			listed := map[string][]string{"a": {"ink", "haze", "grain"}}
			b := builder{tx: tx, ctx: ctx, account: g.A, kind: "image", models: []string{"a"}, listed: listed, catalogue: listed,
				mix: learn.Mix{Turns: c.turns}, draft: &draft, rng: dreamtest.Seeded()}
			card, err = b.projectIdea(c.project)
			return err
		})
		var in wire.Inputs
		if err := json.Unmarshal(card.Inputs, &in); err != nil {
			t.Fatal(err)
		}
		if loaded := learn.Names(learn.StackOf(in.Params["loras"])); !slices.Equal(loaded, c.loaded) || !slices.Equal(draft.LoRAs, c.loaded) || !slices.Equal(in.Offered, c.offered) {
			t.Errorf("%s: loaded %v and offered %v, want %v and %v", name, loaded, in.Offered, c.loaded, c.offered)
		}
	}
}
