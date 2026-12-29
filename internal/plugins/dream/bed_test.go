package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// New clips mostly animate a liked picture, but their exploring, project and cloud turns come up while
// pictures wait, and exploring reaches past the quick models Draft First drafts on.
func TestNewClipsExploreWhilePicturesWait(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	if err := library.Migrate(t.Context(), g.db); err != nil {
		t.Fatal(err)
	}
	g.image("a pier", star)
	g.exec("INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,enabled) VALUES (?,'Reef','a reef','','','{}',1)", g.a.ID)
	frame := queue.Capabilities{StartFrame: true}
	sources, models, plain := map[string]int{}, map[string]int{}, 0
	const turns = 200
	for i := range turns {
		g.read(func(ctx context.Context, tx *sql.Tx) error {
			c, err := builder{s: &service{Store: g.db, Taste: tasted(g.db, nil)}, tx: tx, ctx: ctx, account: g.a, kind: "video", provider: store.ProviderRadiance,
				models: []string{"quick", "full"}, cloud: []string{"cloud"}, kindCount: i, draft: &writing{}, rng: rand.New(rand.NewPCG(uint64(i), 1)),
				prompts: []taste.Liked{{Prompt: "a pier"}}, settings: personal{DraftFirst: true, Exploration: "balanced"},
				steering: taste.Steering{On: true}, mix: mix{kind: "video", judged: map[string]tally{"model:full": {1, 20}}},
				cards:  map[string]queue.Capabilities{"quick": frame, "full": frame},
				shapes: map[string]shape{"quick": {width: 832, height: 480, quick: true}, "full": {rank: 2, width: 832, height: 480}}}.idea()
			if c.Provider == store.ProviderCloud {
				sources["cloud"]++
			} else {
				sources[c.Source]++
			}
			c.Kind = "video"
			if c.plain() {
				plain++
			}
			var in inputs
			_ = json.Unmarshal(c.Inputs, &in)
			if c.Source == "animate" {
				models[in.Model]++
				if in.Model == "full" && (!strings.Contains(c.Reason, "Giving Full another try") || c.clip.approach == "") {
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

// A taste idea leaves off the LoRAs its basis loaded once Dream has shown them enough, and has the
// writer choose from others.
func TestTasteIdeasRotateOverusedLoRAs(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	if err := library.Migrate(t.Context(), g.db); err != nil {
		t.Fatal(err)
	}
	id := g.image("a harbour", map[string]any{"model": "theirs", "verdict": "star", "settings": `{"loras":[{"name":"grain","strength":0.6}]}`})
	for _, used := range []int{0, overusedAfter} {
		var draft writing
		var in inputs
		g.read(func(ctx context.Context, tx *sql.Tx) error {
			c, err := builder{s: &service{Store: g.db, Taste: tasted(g.db, nil)}, tx: tx, ctx: ctx, account: g.a, kind: "image", provider: store.ProviderRadiance,
				models: []string{"other", "theirs"}, count: 1, draft: &draft, rng: seeded(), steering: taste.Steering{On: true},
				mix:     mix{kind: "image", used: map[string]int{"lora:grain": used}, made: 10},
				prompts: []taste.Liked{{ID: id, Prompt: "a harbour"}}, catalogue: map[string][]string{"theirs": {"grain", "ink", "glow"}}}.idea()
			_ = json.Unmarshal(c.Inputs, &in)
			return err
		})
		if !draft.sized {
			t.Fatal("the idea should be made as its basis was")
		}
		loaded, offered := names(stackOf(in.Params["loras"])), names(draft.offered)
		if used == 0 && (!slices.Equal(loaded, []string{"grain"}) || len(offered) != 0) {
			t.Errorf("a rested LoRA should be kept: %v, offered %v", loaded, offered)
		}
		if used > 0 && (len(loaded) != 0 || len(offered) != 2 || slices.Contains(offered, "grain")) {
			t.Errorf("an overused LoRA should give way to others: %v, offered %v", loaded, offered)
		}
	}
}

// A less liked model is tried by turns clean, at another guidance within its range, and with other LoRAs.
func TestExperimentsVaryHowAModelRuns(t *testing.T) {
	t.Parallel()
	b := builder{rng: seeded(), learnt: learnt{guidance: map[string]float64{"m": 3}}, cards: map[string]queue.Capabilities{"m": {GuidanceRange: []float64{2.5, 3.5}}}}
	seen := map[string]int{}
	for range 200 {
		params := map[string]any{}
		offered := b.experiment("m", []string{"ink"}, params)
		switch cfg, set := number(params["guidance_scale"]); {
		case set && (cfg != 2.5 && cfg != 3.5 || len(offered) > 0):
			t.Fatalf("guidance %v, offered %v", cfg, offered)
		case set:
			seen["guidance"]++
		case len(offered) > 0:
			seen["loras"]++
		default:
			seen["clean"]++
		}
	}
	if len(seen) != 3 {
		t.Errorf("experiments should vary: %v", seen)
	}
}

// A LoRA the Library describes as a subject, pose or motion leads the idea it is loaded for, in place of
// a drawn subject, action and framing; a style explored leads the look; others leave the draw alone.
func TestLoadedLoRAsLeadTheIdea(t *testing.T) {
	t.Parallel()
	known := library.LoRAs{"leap": {Role: library.RoleMotion, Description: "Leaping over things"}, "ink": {Role: library.RoleStyle, Description: "Ink wash"},
		"glow": {Role: library.RoleEnhancer, Description: "Soft light"}, "blank": {Role: library.RoleConcept}}
	drawn := look{Action: "reading", Subject: "a heron", Framing: "a close-up", Medium: "a 3D render", Lighting: "candlelight"}
	for name, c := range map[string]struct {
		lora, aim string
		want      look
		leads     bool
	}{
		"motion":         {"leap", "", look{Medium: "a 3D render", Lighting: "candlelight"}, true},
		"explored style": {"ink", "the ink LoRA", look{Action: "reading", Subject: "a heron", Framing: "a close-up", Lighting: "candlelight"}, true},
		"style":          {"ink", "", drawn, false},
		"enhancer":       {"glow", "", drawn, false},
		"undescribed":    {"blank", "the blank LoRA", drawn, false},
	} {
		w := writing{kind: "image", model: "m", loras: []string{c.lora}, aim: c.aim, known: known, look: drawn}
		if w.yield(); w.look != c.want {
			t.Errorf("%s: the look is %+v, want %+v", name, w.look, c.want)
		}
		if user := w.messages(store.Account{}, "")[1].Content; strings.Contains(user, "This is made to show what "+c.lora+" can do") != c.leads {
			t.Errorf("%s: whether the LoRA leads should be %v:\n%s", name, c.leads, user)
		}
	}
	w := writing{kind: "image", model: "m", mode: "revisit", change: "Move to a pier.", source: "a heron", loras: []string{"leap"}, known: known}
	if user := w.changeMessages(store.Account{}, "")[1].Content; !strings.Contains(user, "Keep what leap is loaded for") {
		t.Errorf("a revisit should keep what its LoRA is for:\n%s", user)
	}
}

// Dream's writers read what the Library says the model does best, and a clip's loaded motion LoRA takes
// the drawn story's place.
func TestWritersDesignAroundLibraryNotes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a, sent := fakeChat(t, "resident", `{"prompt":"A gull lands on a wet rail."}`)
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	if err := library.Import(ctx, s.Store, []library.Entry{
		{Kind: "models", ID: "m", Name: "Moss", Description: "Weathered harbours and rain", Data: []byte(`{"kind":"image"}`)},
		{Kind: "loras", ID: "leap", Name: "Leap", Description: "Leaping over low things", Data: []byte(`{"role":"motion","triggers":["leaps over"]}`)},
	}); err != nil {
		t.Fatal(err)
	}
	c := card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
	if err := s.writeIdea(ctx, a, &c, writing{template: c.Prompt, kind: "image", model: "m"}); err != nil {
		t.Fatal(err)
	}
	clip := card{Kind: "video", Source: "explore", Prompt: "a gull", Inputs: json.RawMessage(`{"model":"m","params":{"loras":[{"name":"leap","weight":1}]}}`), clip: clipWriting{approach: lessLikedApproach}}
	if err := s.writeClip(ctx, a, &clip, map[string]queue.Capabilities{"m": {Kind: "video"}}, 5, "off"); err != nil {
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
	var in inputs
	_ = json.Unmarshal(clip.Inputs, &in)
	if in.Motion == nil || in.Motion.Story != "" {
		t.Errorf("the LoRA's motion should take the drawn story's place: %+v", in.Motion)
	}
}

// Each take of a love pair of clips says what sets it apart and the card why there are two; one whose
// model can't run is written for another its project allows, with the project's brief.
func TestLoveClipsSayWhatDiffers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	for name, c := range map[string]struct {
		selected []string
		seconds  int
		labels   []string
		reason   string
	}{
		"same length": {[]string{"h3"}, 5, []string{"Another Seed", "New Take"}, "Growing a clip you liked: another seed and a new take"},
		"longer":      {[]string{"h3"}, 8, []string{"Another Seed", "Longer Take · 8s"}, "Growing a clip you liked: another seed and a longer take"},
		"another":     {[]string{"moss", "fern"}, 5, []string{"Another Seed", "New Take"}, "Growing a clip you liked: another seed and a new take, on Fern"},
	} {
		s, a, sent := fakeChat(t, "resident", h3Reply)
		if err := library.Migrate(ctx, s.Store); err != nil {
			t.Fatal(err)
		}
		g := shelf{t, s.Store, a}
		clip := g.image("the lantern sways", map[string]any{"kind": "video", "mime": "video/mp4", "model": "h3", "settings": `{"seconds":5}`})
		project := g.add("dream_projects", map[string]any{"name": "Lanterns", "description": "paper lanterns", "styles": "", "avoid": "", "options": `{"constraints":{"models":["h3","fern"]}}`, "enabled": 1})
		c0 := card{Kind: "video", Members: 2, Source: "love", SourceID: &clip, ProjectID: &project, Prompt: "the lantern sways", Inputs: json.RawMessage(`{}`)}
		c0.ID = g.card("video", "love", "pending", map[string]any{"source_id": clip})
		if err := s.writeLoveClip(ctx, a, &c0, c.selected, nil, c.seconds, "off", leaning{}); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := labels(c0); !slices.Equal(got, c.labels) || c0.Reason != c.reason {
			t.Errorf("%s: takes %q as %q, want %q as %q", name, got, c0.Reason, c.labels, c.reason)
		}
		if last := (*sent)[len(*sent)-1]; !strings.Contains(last, "Dream project (Lanterns):") {
			t.Errorf("%s: the new take should follow the project's brief:\n%s", name, last)
		}
		g.read(func(ctx context.Context, tx *sql.Tx) error {
			var reason string
			err := tx.QueryRowContext(ctx, "SELECT reason FROM dream_cards WHERE id=?", c0.ID).Scan(&reason)
			if reason != c.reason {
				t.Errorf("%s: the card keeps %q", name, reason)
			}
			return err
		})
		jobs, err := (&service{Store: s.Store, Taste: s.Taste, Radiance: s.Radiance, Queue: queue.New(ctx, s.Store, nil, nil, map[string]queue.Provider{"video": idle{}})}).makeJobs(ctx, a, c0, c.selected, nil, nil, c.seconds, leaning{})
		if err != nil || len(jobs) != 2 || jobs[0].Model != jobs[1].Model || seedOf(jobs[0]) == seedOf(jobs[1]) {
			t.Errorf("%s: the takes should run on one model, each on its own seed: %v %+v", name, err, jobs)
		}
	}
}

func seedOf(job store.Job) string {
	var request struct{ Seed json.Number }
	_ = json.Unmarshal(job.Request, &request)
	return request.Seed.String()
}

// Every comparison labels its sides and says why it was made, naming LoRAs as the Library does.
func TestComparisonsSayWhatTheyVary(t *testing.T) {
	t.Parallel()
	k := library.LoRAs{"soft_glow": {Description: "Soft light"}}
	source := base{prompt: "a pier", model: "a", params: map[string]any{"guidance_scale": 3.0}}
	want := map[string]string{"model": "Comparing models on a clip you liked", "lora": "Seeing what Soft Glow adds to a clip you liked",
		"strength": "Finding the best strength of Soft Glow on a clip you liked", "cfg": "Comparing guidance on a clip you liked", "wording": "Comparing two wordings of a clip you liked"}
	for _, x := range comparisonAxes(source, []string{"a", "b"}, map[string][]string{"a": {"soft_glow"}}, nil, learnt{loras: k, reword: true}, seeded()) {
		if got := x.why("a clip you liked", k); got != want[x.name] || x.question == "" {
			t.Errorf("%s: %q, want %q", x.name, got, want[x.name])
		}
		delete(want, x.name)
		for _, s := range x.sides {
			if x.name != "model" && s.Label == "" || strings.Contains(s.Label, "soft_glow") {
				t.Errorf("%s: a side is labelled %q", x.name, s.Label)
			}
		}
	}
	if len(want) != 0 {
		t.Errorf("no comparison of %v", want)
	}
}

// A model the account likes poorly is still compared, less often than another.
func TestPoorModelsAreStillCompared(t *testing.T) {
	t.Parallel()
	picks := draws(1000, func(rng *rand.Rand) string {
		for _, x := range comparisonAxes(base{model: "a", params: map[string]any{}}, []string{"a", "poor", "fine"}, nil, nil,
			learnt{poor: func(model string) bool { return model == "poor" }}, rng) {
			if x.name == "model" {
				return x.sides[1].Model
			}
		}
		return ""
	})
	if picks["poor"] < 150 || picks["poor"] > picks["fine"]/2 {
		t.Errorf("a poor model should be compared for a bounded share: %v", picks)
	}
}
