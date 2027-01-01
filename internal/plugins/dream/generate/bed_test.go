package generate

import (
	"context"
	"database/sql"
	"encoding/json"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// New clips mostly animate a liked picture, but their exploring, project and cloud turns come up while
// pictures wait, and exploring reaches past the quick models Draft First drafts on.
func TestNewClipsExploreWhilePicturesWait(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	if err := library.Migrate(t.Context(), g.DB); err != nil {
		t.Fatal(err)
	}
	g.Image("a pier", dreamtest.Star)
	g.Exec("INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,enabled) VALUES (?,'Reef','a reef','','','{}',1)", g.A.ID)
	frame := capability.Set{StartFrame: true}
	sources, models, plain := map[string]int{}, map[string]int{}, 0
	const turns = 200
	for i := range turns {
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			c, err := builder{s: New(&core.Service{Store: g.DB, Core: dreamtest.Tasted(g.DB, nil)}), tx: tx, ctx: ctx, account: g.A, kind: "video", provider: provenance.ProviderRadiance,
				models: []string{"quick", "full"}, cloud: []string{"cloud"}, kindCount: i, draft: &writer.Writing{}, rng: rand.New(rand.NewPCG(uint64(i), 1)),
				prompts: []taste.Liked{{Prompt: "a pier"}}, settings: wire.Personal{DraftFirst: true, Exploration: "balanced"},
				steering: taste.Steering{On: true}, mix: learn.Mix{Kind: "video", Judged: map[string]learn.Tally{"model:full": {Liked: 1, Total: 20}}},
				cards:  map[string]capability.Set{"quick": frame, "full": frame},
				shapes: map[string]requests.Shape{"quick": {Width: 832, Height: 480, Quick: true}, "full": {Rank: 2, Width: 832, Height: 480}}}.idea()
			if c.Provider == provenance.ProviderCloud {
				sources["cloud"]++
			} else {
				sources[c.Source]++
			}
			c.Kind = "video"
			if c.Pictureless() {
				plain++
			}
			var in wire.Inputs
			_ = json.Unmarshal(c.Inputs, &in)
			if c.Source == "animate" {
				models[in.Model]++
				if in.Model == "full" && (!strings.Contains(c.Reason, "Giving Full another try") || c.Clip.Approach == "") {
					t.Errorf("a less liked model's clip should say why and change approach: %q", c.Reason)
				}
			}
			return err
		})
	}
	if sources["animate"] < turns/3 || sources["explore"] < turns/20 || sources["project"] < turns/20 || sources["cloud"] < turns/20 {
		t.Errorf("each kind of turn should have a share: %v", sources)
	}
	if models["full"] == 0 || models["full"] > models["quick"]/2 {
		t.Errorf("exploring should try the poorly liked full model for a bounded share: %v", models)
	}
	if plain != 0 {
		t.Errorf("%d clips written by choice would give way to an animation", plain)
	}
}

// A taste idea made as its basis was leaves the basis's LoRAs behind, and has the writer choose from those in
// line only when its turn comes.
func TestTasteIdeasLeaveTheirBasissLoRAs(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	if err := library.Migrate(t.Context(), g.DB); err != nil {
		t.Fatal(err)
	}
	id := g.Image("a harbour", map[string]any{"model": "theirs", "verdict": "star", "settings": `{"loras":[{"name":"grain","strength":0.6}]}`})
	for _, plain := range []int{0, 2} {
		var draft writer.Writing
		var in wire.Inputs
		g.Read(func(ctx context.Context, tx *sql.Tx) error {
			c, err := builder{s: New(&core.Service{Store: g.DB, Core: dreamtest.Tasted(g.DB, nil)}), tx: tx, ctx: ctx, account: g.A, kind: "image", provider: provenance.ProviderRadiance,
				models: []string{"other", "theirs"}, count: 1, draft: &draft, rng: dreamtest.Seeded(), steering: taste.Steering{On: true},
				mix:     learn.Mix{Kind: "image", Turns: learn.Turns{Plain: plain, Loaded: map[string]int{"grain": 1}}},
				prompts: []taste.Liked{{ID: id, Prompt: "a harbour"}}, catalogue: map[string][]string{"theirs": {"grain", "ink", "glow"}}}.idea()
			_ = json.Unmarshal(c.Inputs, &in)
			return err
		})
		if !draft.Sized || in.Params["loras"] != nil {
			t.Fatalf("the idea should be made as its basis was but for its LoRAs: %+v", in)
		}
		offered := learn.Names(draft.Offered)
		slices.Sort(offered)
		if want := map[int][]string{0: {}, 2: {"glow", "ink"}}[plain]; !slices.Equal(offered, want) || len(in.Offered) != len(want) {
			t.Errorf("after %d plain cards its writer was offered %v, and the card keeps %v", plain, offered, in.Offered)
		}
	}
}

// A less liked model is tried by turns as it is and at another guidance within its range.
func TestExperimentsVaryHowAModelRuns(t *testing.T) {
	t.Parallel()
	b := builder{rng: dreamtest.Seeded(), learnt: learn.Learnt{Guidance: map[string]float64{"m": 3}}, cards: map[string]capability.Set{"m": {GuidanceRange: []float64{2.5, 3.5}}}}
	seen := map[string]int{}
	for range 200 {
		params := map[string]any{}
		b.experiment("m", params)
		switch cfg, set := core.Number(params["guidance_scale"]); {
		case set && cfg != 2.5 && cfg != 3.5:
			t.Fatalf("guidance %v", cfg)
		case set:
			seen["guidance"]++
		default:
			seen["clean"]++
		}
	}
	if len(seen) != 2 {
		t.Errorf("experiments should vary: %v", seen)
	}
}

// Dream's writers read what the Library says the model does best, and a clip what its loaded motion
// LoRA is for.
func TestWritersDesignAroundLibraryNotes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A gull lands on a wet rail."}`)
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	if err := records.Import(ctx, s.Store, []records.Entry{
		{Kind: "models", ID: "m", Name: "Moss", Description: "Weathered harbours and rain", Data: []byte(`{"kind":"image"}`)},
		{Kind: "loras", ID: "leap", Name: "Leap", Description: "Leaping over low things", Data: []byte(`{"role":"motion","triggers":["leaps over"]}`)},
	}); err != nil {
		t.Fatal(err)
	}
	c := wire.Card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
	if err := s.writer.WriteIdea(ctx, a, &c, writer.Writing{Template: c.Prompt, Kind: "image", Model: "m"}); err != nil {
		t.Fatal(err)
	}
	clip := wire.Card{Kind: "video", Source: "explore", Prompt: "a gull", Inputs: json.RawMessage(`{"model":"m","params":{"loras":[{"name":"leap","weight":1}]}}`), Clip: wire.ClipWriting{Approach: lessLikedApproach}}
	if err := s.writer.WriteClip(ctx, a, &clip, map[string]capability.Set{"m": {Kind: "video"}}, 5, "off"); err != nil {
		t.Fatal(err)
	}
	for i, wants := range map[int][]string{0: {"What m does best, as data: Weathered harbours and rain"},
		len(*sent) - 1: {"Weathered harbours and rain", "leap (Leap: Leaping over low things; role: motion; triggers: leaps over)", "This is made to show what leap can do", lessLikedApproach}} {
		for _, want := range wants {
			if !strings.Contains((*sent)[i], want) {
				t.Errorf("call %d should say %q:\n%s", i, want, (*sent)[i])
			}
		}
	}
	var in wire.Inputs
	_ = json.Unmarshal(clip.Inputs, &in)
	if len(in.Ideas) != 1 || !strings.Contains((*sent)[len(*sent)-1], in.Ideas[0].Prompt) {
		t.Errorf("the clip should be written from its idea: %+v", in.Ideas)
	}
	for _, card := range []*wire.Card{&c, &clip} {
		card.KeepWriter()
		if got := wire.ReadInputs(card.Inputs).Writer; got != "writer" {
			t.Errorf("a card written by the writer says it was %q", got)
		}
	}
}

func seedOf(job jobs.Job) string {
	var request struct{ Seed json.Number }
	_ = json.Unmarshal(job.Request, &request)
	return request.Seed.String()
}
