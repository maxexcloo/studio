package dream

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
)

func seeded() *rand.Rand { return rand.New(rand.NewPCG(1, 2)) }

func draws(n int, pick func(*rand.Rand) string) map[string]int {
	rng, out := seeded(), map[string]int{}
	for range n {
		out[pick(rng)]++
	}
	return out
}

func TestMixWeighsLikeRateSpreadAndTheLastClip(t *testing.T) {
	t.Parallel()
	m := mix{judged: map[string]tally{"model:a": {9, 10}, "model:b": {0, 5}}, used: map[string]int{"model:a": 18, "lora:ink": 4}, made: 20,
		runs: map[string]int{"a": 99, "b": 99}}
	if got := m.weight("a"); math.Abs(got-10.0/12*10.0/12*spreadFloor) > 1e-9 {
		t.Errorf("a model making most of the latest images keeps the floor of its weight: %v", got)
	}
	if got := m.spread("lora:ink"); got != .2 {
		t.Errorf("a LoRA should rest harder the more of the latest results loaded it: %v", got)
	}
	m.used = nil
	m.made = 0
	plain := draws(1000, func(rng *rand.Rand) string { return m.model([]string{"a", "b"}, nil, rng) })
	if plain["a"] < 10*plain["b"] || plain["b"] == 0 {
		t.Errorf("a model that keeps well should be drawn far more, leaving the other some turns: %v", plain)
	}
	if picks := draws(1000, func(rng *rand.Rand) string { return m.model([]string{"a", "b"}, map[string]float64{"model:b": 5}, rng) }); picks["b"] < 2*plain["b"] {
		t.Errorf("comparisons should still steer the draw: %v", picks)
	}
	if picks := draws(1000, func(rng *rand.Rand) string {
		return m.model([]string{"a", "b"}, map[string]float64{"model:b": 50}, rng)
	}); picks["b"] > picks["a"]/2 {
		t.Errorf("a model often compared should not crowd out one liked far more: %v", picks)
	}
	clips := mix{last: "a"}
	if picks := draws(1000, func(rng *rand.Rand) string { return clips.model([]string{"a", "b"}, nil, rng) }); picks["a"] > picks["b"]/2 {
		t.Errorf("consecutive clips should change model: %v", picks)
	}
	poor := mix{judged: map[string]tally{"model:a": {18, 20}, "model:b": {2, 20}}}
	if picks := draws(1000, func(rng *rand.Rand) string { return poor.model([]string{"a", "b"}, nil, rng) }); picks["b"] != 0 {
		t.Errorf("a model that keeps poorly should be left out of the mix: %v", picks)
	}
	if got := poor.model([]string{"b"}, nil, seeded()); got != "b" {
		t.Errorf("a poor model is still drawn when no other remains: %q", got)
	}
}

func TestTasteSteersTheMix(t *testing.T) {
	t.Parallel()
	lean := leaning{steering: taste.Steering{On: true,
		Likes:    taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "liked"}, {Kind: "loras", ID: "ink"}}},
		Dislikes: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "Disliked"}}},
		Never:    taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "never", Never: true}, {Kind: "loras", ID: "grit", Never: true}}}}}
	m := mix{lean: lean}
	picks := draws(1000, func(rng *rand.Rand) string { return m.model([]string{"liked", "plain", "disliked", "never"}, nil, rng) })
	if picks["never"] != 0 || picks["liked"] < picks["plain"] || picks["plain"] < picks["disliked"] {
		t.Errorf("the mix should favour liked models, lean away from disliked ones and never draw one marked never: %v", picks)
	}
	if got := m.untried([]string{"grit"}, seeded()); got != "" {
		t.Errorf("exploring should not try a LoRA marked never: %q", got)
	}
	loras := draws(1000, func(rng *rand.Rand) string {
		return m.drawLoRA([]string{"plain", "ink", "grit"}, func(string) float64 { return 1 }, rng)
	})
	if loras["grit"] != 0 || loras["ink"] <= loras["plain"] || loras["plain"] == 0 {
		t.Errorf("a liked LoRA should lead without winning every time, and one marked never stay out: %v", loras)
	}
	params := map[string]any{"loras": []any{map[string]any{"name": "grit", "weight": 1.0}, "ink:0.6"}}
	withoutUnwanted(params, lean)
	if loras, _ := params["loras"].([]any); !slices.Equal(loras, []any{"ink:0.6"}) {
		t.Errorf("requests should drop LoRAs marked never: %v", params["loras"])
	}
}

func TestExploringFavoursNewLittleRunAndLessLikedModels(t *testing.T) {
	t.Parallel()
	m := mix{kind: "image", judged: map[string]tally{"model:often": {18, 20}, "model:meh": {8, 20}, "lora:tried": {1, 1}},
		runs: map[string]int{"often": 99, "meh": 99, "old": 0, "new": 0}, added: map[string]int64{"new": time.Now().UnixMilli(), "old": 1}}
	picks := draws(2000, func(rng *rand.Rand) string {
		return m.explore([]string{"chosen", "often", "meh", "old", "new"}, "chosen", "balanced", rng)
	})
	if picks["chosen"] != 0 || picks["new"] < 2*picks["old"] || picks["old"] < 2*picks["meh"] || picks["meh"] < picks["often"]*3/2 || picks["often"] == 0 {
		t.Errorf("exploring should try the new, then the little run, then the less liked: %v", picks)
	}
	if got := m.untried([]string{"tried", "fresh"}, seeded()); got != "fresh" {
		t.Errorf("only an untried LoRA is explored: %q", got)
	}
}

// A model liked poorly is experimented with for a share that follows Exploration, rests while the latest
// results hold one of its own, and never comes up against Taste.
func TestPoorModelsGetBoundedExperiments(t *testing.T) {
	t.Parallel()
	m := mix{kind: "video", judged: map[string]tally{"model:poor": {1, 20}, "model:banned": {1, 20}}, runs: map[string]int{"fine": 99, "poor": 99},
		lean: leaning{steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "banned", Never: true}}}}}}
	models := []string{"chosen", "fine", "poor", "banned"}
	for exploration, share := range experimentShare {
		picks := draws(4000, func(rng *rand.Rand) string { return m.explore(models, "chosen", exploration, rng) })
		if got := float64(picks["poor"]) / 4000; math.Abs(got-share) > .04 || picks["banned"] != 0 {
			t.Errorf("%s: a poor model took %.2f of draws, want %.2f: %v", exploration, got, share, picks)
		}
	}
	m.used, m.made = map[string]int{"model:poor": 1}, 10
	if picks := draws(500, func(rng *rand.Rand) string { return m.explore(models, "chosen", "exploratory", rng) }); picks["poor"] != 0 {
		t.Errorf("a poor model just tried should rest: %v", picks)
	}
	if got := m.explore([]string{"chosen", "poor", "banned"}, "chosen", "exploratory", seeded()); got != "" {
		t.Errorf("with nothing else to explore there is no model: %q", got)
	}
}

// Dream tests a new or little run model first, whatever its favourites, until it makes half of the latest
// results or has been tried out.
func TestTheMixTestsNewAndLittleRunModelsFirst(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"image", "video"} {
		m := mix{kind: kind, judged: map[string]tally{"model:favourite": {19, 20}}, runs: map[string]int{"favourite": 99, "old": testRuns[kind] - 1}, added: map[string]int64{"new": time.Now().UnixMilli()}}
		models := []string{"favourite", "old", "new"}
		draw := func() map[string]int {
			return draws(2000, func(rng *rand.Rand) string { return m.model(models, nil, rng) })
		}
		if picks := draw(); picks["new"] < picks["favourite"] || picks["favourite"] == 0 {
			t.Errorf("%s: the new model should go first: %v", kind, picks)
		}
		m.used, m.made = map[string]int{"model:new": 6}, 10
		if picks := draw(); picks["new"] > picks["favourite"] {
			t.Errorf("%s: a new model making most of the latest results should give way: %v", kind, picks)
		}
		m.used, m.made, m.runs["new"], m.runs["old"] = nil, 0, 2*testRuns[kind], testRuns[kind]
		if picks := draw(); picks["favourite"] < picks["new"]+picks["old"] {
			t.Errorf("%s: a model tried out should compete on its likes: %v", kind, picks)
		}
		m.lean = leaning{steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "new", Never: true}}}}}
		m.runs["new"] = 0
		if picks := draw(); picks["new"] != 0 {
			t.Errorf("%s: a new model marked never should stay out: %v", kind, picks)
		}
	}
}

// Drawn LoRAs go round: a favourite leads but rests once a card in the deck or the latest results load it.
func TestLoRAsRotate(t *testing.T) {
	t.Parallel()
	catalogue := []string{"top", "fine", "fresh"}
	k := learnt{scores: map[string]float64{"lora:top": 3}}
	m := mix{judged: map[string]tally{"lora:top": {18, 20}, "lora:fine": {6, 10}}}
	draw := func() map[string]int {
		return draws(1000, func(rng *rand.Rand) string {
			params := map[string]any{}
			prefer(params, "m", catalogue, k, 0, m, rng)
			return names(stackOf(params["loras"]))[0]
		})
	}
	fresh := draw()
	if fresh["top"] <= fresh["fine"] || fresh["top"] > 700 || fresh["fine"] == 0 || fresh["fresh"] == 0 {
		t.Errorf("the favourite should lead without winning every time: %v", fresh)
	}
	m.inDeck = map[string]bool{"top": true}
	waiting := draw()
	if waiting["top"] > fresh["top"]/2 {
		t.Errorf("a LoRA waiting in the deck should rest: %v, before %v", waiting, fresh)
	}
	m.inDeck, m.used, m.made = nil, map[string]int{"lora:top": 5}, 10
	if used := draw(); used["top"] > fresh["top"]/2 {
		t.Errorf("a LoRA the latest results load should rest: %v, before %v", used, fresh)
	}
	if !m.overused("top") || m.overused("fine") {
		t.Error("only a LoRA the latest results load often is overused")
	}
	b := builder{mix: m, learnt: k, rng: seeded()}
	b.mix.used = nil
	firsts := map[string]int{}
	for range 200 {
		offered := names(b.offer("m", append([]string{"other", "last"}, catalogue...), nil))
		if len(offered) != offeredLoRAs || !slices.ContainsFunc(offered, func(name string) bool { return m.judged["lora:"+name].total == 0 }) {
			t.Fatalf("an offer should hold %d LoRAs, an untried one among them: %v", offeredLoRAs, offered)
		}
		firsts[offered[0]]++
	}
	if len(firsts) != 5 {
		t.Errorf("no LoRA should be pinned first: %v", firsts)
	}
}

// Clips spread models and LoRAs as images do, and a waiting comparison's sides hold LoRAs of the deck.
func TestReadMixSpreadsClipsAndReadsComparisonSides(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	job := g.add("jobs", map[string]any{"kind": "video", "model": "v", "request": `{"loras":[{"name":"sway","weight":1}]}`, "status": "done", "created_at": time.Now().Add(-48 * time.Hour).UnixMilli(), "updated_at": 0})
	g.exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.card("video", "animate", "decided", nil), job)
	g.card("video", "comparison", "pending", map[string]any{"inputs": `{"sides":[{"label":"a","params":{"loras":[{"name":"drift","weight":1}]}},{"label":"b"}]}`})
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		m, err := readMix(ctx, tx, g.a.ID, "video")
		if m.made != 1 || m.used["model:v"] != 1 || m.used["lora:sway"] != 1 || m.last != "v" {
			t.Errorf("clips should count towards the spread: %+v", m)
		}
		if !m.inDeck["drift"] || len(m.inDeck) != 1 {
			t.Errorf("a waiting comparison's LoRAs are in the deck: %v", m.inDeck)
		}
		return err
	})
}

func TestComparisonsDrawTheOtherModel(t *testing.T) {
	t.Parallel()
	source := base{prompt: "a lighthouse", model: "a", params: map[string]any{}}
	seen := map[string]bool{}
	rng := seeded()
	for range 50 {
		for _, x := range comparisonAxes(source, []string{"a", "b", "c", "d"}, nil, nil, learnt{}, rng) {
			if x.name == "model" {
				if x.sides[0].Model != "a" || x.third == nil || x.third.Model == x.sides[1].Model || x.third.Model == "a" {
					t.Fatalf("a model comparison pits the base against two other models: %+v", x)
				}
				seen[x.sides[1].Model] = true
			}
		}
	}
	if len(seen) != 3 {
		t.Fatalf("the base should be compared with every other model in turn, not only the first: %v", seen)
	}
}

func TestReadMixCountsOrdinaryVerdictsAndTheLastClip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var m mix
	err := db.Write(ctx, func(tx *sql.Tx) error {
		card := func(kind, source, passReason, model, choice string) error {
			var id, job int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at,source,pass_reason)
				VALUES (?,'single',?,'decided','fixture','fixture',0,1,?,?) RETURNING id`, a.ID, kind, source, passReason).Scan(&id); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,?,?,'{"loras":[{"name":"ink","weight":1}]}','done',unixepoch()*1000,0) RETURNING id`, a.ID, kind, model).Scan(&job); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", id, job); err != nil {
				return err
			}
			var media int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id)
				VALUES (?,?,'x',1,1,0,'image/png','fixture',?,0,?) RETURNING id`, a.ID, kind, model, job).Scan(&media); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", id, media, choice)
			return err
		}
		for _, c := range [][5]string{
			{"image", "taste", "", "a", "keep"}, {"image", "explore", "taste", "a", "pass"}, {"image", "comparison", "", "a", "keep"},
			{"image", "taste", "similar", "a", "pass"}, {"image", "taste", "", "a", "like"}, {"video", "animate", "", "v", "keep"},
		} {
			if err := card(c[0], c[1], c[2], c[3], c[4]); err != nil {
				return err
			}
		}
		var err error
		if m, err = readMix(ctx, tx, a.ID, "image"); err != nil {
			return err
		}
		clips, err := readMix(ctx, tx, a.ID, "video")
		if clips.last != "v" {
			t.Errorf("the last clip's model should be known: %q", clips.last)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := m.judged["model:a"]; got != (tally{1, 3}) {
		t.Errorf("only ordinary likes and passes should count, one too similar among them, and an accept for neither: %+v", got)
	}
	if m.made != 5 || m.used["lora:ink"] != 5 || m.runs["a"] != 5 || m.explored != 1 {
		t.Errorf("every Dream image of the day counts towards the spread: %+v", m)
	}
}

func TestUntriedSkipsLoRAsAlreadyInDeck(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var m mix
	err := db.Write(ctx, func(tx *sql.Tx) error {
		add := func(status, lora string) error {
			var cardID, jobID int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single','video',?,'fixture','fixture',0,'animate') RETURNING id`, a.ID, status).Scan(&cardID); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,'video','h3',json_object('loras',json_array(json_object('name',?,'weight',1))),'done',unixepoch()*1000,0) RETURNING id`, a.ID, lora).Scan(&jobID); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,active) VALUES (?,?,1)", cardID, jobID)
			return err
		}
		if err := add("ready", "waiting_lora"); err != nil {
			return err
		}
		if err := add("generating", "busy_lora"); err != nil {
			return err
		}
		var err error
		m, err = readMix(ctx, tx, a.ID, "video")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := m.untried([]string{"waiting_lora", "busy_lora", "fresh_lora"}, seeded()); got != "fresh_lora" {
		t.Fatalf("untried should skip LoRAs already on ready or generating cards, got %q (inDeck=%v)", got, m.inDeck)
	}
	if got := m.untried([]string{"waiting_lora", "busy_lora"}, seeded()); got != "" {
		t.Fatalf("untried should return empty when every unjudged LoRA is already in the deck, got %q", got)
	}
}

func TestMixWeighsLikesByGPUTime(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var m mix
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		run := func(times int, model, provider, origin string, took int64) error {
			for range times {
				if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,model,provider,request,status,origin,created_at,started_at,updated_at)
					VALUES (?1,'image',?2,?3,'{}','done',?4,unixepoch()*1000,1,1+?5)`, a.ID, model, provider, origin, took); err != nil {
					return err
				}
			}
			return nil
		}
		if err := errors.Join(
			run(estimateAfter, "quick", "radiance", "dream", 10_000),
			run(estimateAfter, "middle", "radiance", "dream", 15_000),
			run(estimateAfter, "slow", "radiance", "dream", 600_000),
			run(estimateAfter-1, "new", "radiance", "dream", 600_000),
			run(estimateAfter, "cloud", "cloud", "dream", 600_000),
			run(estimateAfter, "theirs", "radiance", "composer", 600_000),
		); err != nil {
			return err
		}
		var err error
		m, err = readMix(ctx, tx, a.ID, "image")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if want := map[string]float64{"quick": 1.5, "middle": 1, "slow": paceFloor}; !maps.Equal(m.pace, want) {
		t.Errorf("only models Dream has run enough on the GPU should have a pace: %v, want %v", m.pace, want)
	}
	if quick, fresh := m.weight("quick"), m.weight("new"); math.Abs(quick-1.5*fresh) > 1e-9 {
		t.Errorf("a model half as long again on each like should weigh less: %v and %v", quick, fresh)
	}
	// However slow, a model liked far more still leads.
	m.judged = map[string]tally{"model:slow": {18, 20}, "model:quick": {7, 20}}
	if slow, quick := m.weight("slow"), m.weight("quick"); slow <= quick {
		t.Errorf("likes should count before time: %v and %v", slow, quick)
	}
	if got := paces(map[string]float64{"only": 9}); got != nil {
		t.Errorf("one timed model has nothing to be quicker than: %v", got)
	}
}
