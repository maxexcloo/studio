package learn

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"math"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestMixWeighsLikeRateSpreadAndTheLastClip(t *testing.T) {
	t.Parallel()
	m := Mix{Judged: map[string]Tally{"model:a": {9, 10}, "model:b": {0, 5}}, Used: map[string]int{"model:a": 18, "lora:ink": 4}, Made: 20,
		runs: map[string]int{"a": 99, "b": 99}}
	if got := m.Weight("a"); math.Abs(got-10.0/12*10.0/12*spreadFloor) > 1e-9 {
		t.Errorf("a model making most of the latest images keeps the floor of its weight: %v", got)
	}
	if got := m.spread("lora:ink"); got != .2 {
		t.Errorf("a LoRA should rest harder the more of the latest results loaded it: %v", got)
	}
	m.Used = nil
	m.Made = 0
	plain := dreamtest.Draws(1000, func(rng *rand.Rand) string { return m.Model([]string{"a", "b"}, nil, rng) })
	if plain["a"] < 10*plain["b"] || plain["b"] == 0 {
		t.Errorf("a model that keeps well should be drawn far more, leaving the other some turns: %v", plain)
	}
	if picks := dreamtest.Draws(1000, func(rng *rand.Rand) string { return m.Model([]string{"a", "b"}, map[string]float64{"model:b": 5}, rng) }); picks["b"] < 2*plain["b"] {
		t.Errorf("comparisons should still steer the draw: %v", picks)
	}
	if picks := dreamtest.Draws(1000, func(rng *rand.Rand) string {
		return m.Model([]string{"a", "b"}, map[string]float64{"model:b": 50}, rng)
	}); picks["b"] > picks["a"]/2 {
		t.Errorf("a model often compared should not crowd out one liked far more: %v", picks)
	}
	clips := Mix{Last: "a"}
	if picks := dreamtest.Draws(1000, func(rng *rand.Rand) string { return clips.Model([]string{"a", "b"}, nil, rng) }); picks["a"] > picks["b"]/2 {
		t.Errorf("consecutive clips should change model: %v", picks)
	}
	poor := Mix{Judged: map[string]Tally{"model:a": {18, 20}, "model:b": {2, 20}}}
	if picks := dreamtest.Draws(1000, func(rng *rand.Rand) string { return poor.Model([]string{"a", "b"}, nil, rng) }); picks["b"] != 0 {
		t.Errorf("a model that keeps poorly should be left out of the mix: %v", picks)
	}
	if got := poor.Model([]string{"b"}, nil, dreamtest.Seeded()); got != "b" {
		t.Errorf("a poor model is still drawn when no other remains: %q", got)
	}
}

func TestExploringFavoursNewLittleRunAndLessLikedModels(t *testing.T) {
	t.Parallel()
	m := Mix{Kind: "image", Judged: map[string]Tally{"model:often": {18, 20}, "model:meh": {8, 20}, "lora:tried": {1, 1}},
		runs: map[string]int{"often": 99, "meh": 99, "old": 0, "new": 0}, Added: map[string]int64{"new": time.Now().UnixMilli(), "old": 1}}
	picks := dreamtest.Draws(2000, func(rng *rand.Rand) string {
		return m.Explore([]string{"chosen", "often", "meh", "old", "new"}, "chosen", "balanced", rng)
	})
	if picks["chosen"] != 0 || picks["new"] < 2*picks["old"] || picks["old"] < 2*picks["meh"] || picks["meh"] < picks["often"]*3/2 || picks["often"] == 0 {
		t.Errorf("exploring should try the new, then the little run, then the less liked: %v", picks)
	}
	if got := m.Untried([]string{"tried", "fresh"}, dreamtest.Seeded()); got != "fresh" {
		t.Errorf("only an untried LoRA is explored: %q", got)
	}
}

// A model liked poorly is experimented with for a share that follows Exploration, rests while the latest
// results hold one of its own, and never comes up against Taste.
func TestPoorModelsGetBoundedExperiments(t *testing.T) {
	t.Parallel()
	m := Mix{Kind: "video", Judged: map[string]Tally{"model:poor": {1, 20}, "model:banned": {1, 20}}, runs: map[string]int{"fine": 99, "poor": 99},
		Lean: Leaning{Steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "banned", Never: true}}}}}}
	models := []string{"chosen", "fine", "poor", "banned"}
	for exploration, share := range experimentShare {
		picks := dreamtest.Draws(4000, func(rng *rand.Rand) string { return m.Explore(models, "chosen", exploration, rng) })
		if got := float64(picks["poor"]) / 4000; math.Abs(got-share) > .04 || picks["banned"] != 0 {
			t.Errorf("%s: a poor model took %.2f of draws, want %.2f: %v", exploration, got, share, picks)
		}
	}
	m.Used, m.Made = map[string]int{"model:poor": 1}, 10
	if picks := dreamtest.Draws(500, func(rng *rand.Rand) string { return m.Explore(models, "chosen", "exploratory", rng) }); picks["poor"] != 0 {
		t.Errorf("a poor model just tried should rest: %v", picks)
	}
	if got := m.Explore([]string{"chosen", "poor", "banned"}, "chosen", "exploratory", dreamtest.Seeded()); got != "" {
		t.Errorf("with nothing else to explore there is no model: %q", got)
	}
}

// Dream tests a new or little run model first, whatever its favourites, until it makes half of the latest
// results or has been tried out.
func TestTheMixTestsNewAndLittleRunModelsFirst(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"image", "video"} {
		m := Mix{Kind: kind, Judged: map[string]Tally{"model:favourite": {19, 20}}, runs: map[string]int{"favourite": 99, "old": testRuns[kind] - 1}, Added: map[string]int64{"new": time.Now().UnixMilli()}}
		models := []string{"favourite", "old", "new"}
		draw := func() map[string]int {
			return dreamtest.Draws(2000, func(rng *rand.Rand) string { return m.Model(models, nil, rng) })
		}
		if picks := draw(); picks["new"] < picks["favourite"] || picks["favourite"] == 0 {
			t.Errorf("%s: the new model should go first: %v", kind, picks)
		}
		m.Used, m.Made = map[string]int{"model:new": 6}, 10
		if picks := draw(); picks["new"] > picks["favourite"] {
			t.Errorf("%s: a new model making most of the latest results should give way: %v", kind, picks)
		}
		m.Used, m.Made, m.runs["new"], m.runs["old"] = nil, 0, 2*testRuns[kind], testRuns[kind]
		if picks := draw(); picks["favourite"] < picks["new"]+picks["old"] {
			t.Errorf("%s: a model tried out should compete on its likes: %v", kind, picks)
		}
		m.Lean = Leaning{Steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "new", Never: true}}}}}
		m.runs["new"] = 0
		if picks := draw(); picks["new"] != 0 {
			t.Errorf("%s: a new model marked never should stay out: %v", kind, picks)
		}
	}
}

// Clips spread models and LoRAs as images do, and a waiting comparison's sides hold LoRAs of the deck.
func TestReadMixSpreadsClipsAndReadsComparisonSides(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	job := g.Add("jobs", map[string]any{"kind": "video", "model": "v", "request": `{"loras":[{"name":"sway","weight":1}]}`, "status": "done", "created_at": time.Now().Add(-48 * time.Hour).UnixMilli(), "updated_at": 0})
	g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.Card("video", "animate", "decided", nil), job)
	g.Card("video", "comparison", "pending", map[string]any{"inputs": `{"sides":[{"label":"a","params":{"loras":[{"name":"drift","weight":1}]}},{"label":"b"}]}`})
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		m, err := ReadMix(ctx, tx, g.A.ID, "video")
		if m.Made != 1 || m.Used["model:v"] != 1 || m.Used["lora:sway"] != 1 || m.Last != "v" {
			t.Errorf("clips should count towards the spread: %+v", m)
		}
		if !m.InDeck["drift"] || len(m.InDeck) != 1 {
			t.Errorf("a waiting comparison's LoRAs are in the deck: %v", m.InDeck)
		}
		return err
	})
}

// A read of the mix cut short fails, rather than drawing from the part that was read.
func TestReadMixFailsWhenAReadIsCutShort(t *testing.T) {
	t.Parallel()
	for name, query := range map[string]string{
		"verdicts": "dm.choice='like'", "latest results": "SELECT j.model,j.request", "runs": "SELECT j.model,count(*)",
		"deck": "SELECT j.request", "deck's results": "SELECT DISTINCT l.name",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := dreamtest.NewShelf(t)
			for _, status := range []string{"decided", "ready"} {
				job := g.Add("jobs", map[string]any{"kind": "image", "model": "a", "request": "{}", "status": "done", "created_at": time.Now().UnixMilli(), "updated_at": 0})
				card := g.Card("image", "taste", status, map[string]any{"decided_by": "you"})
				g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job)
				image := g.Image("a pier", map[string]any{"job_id": job})
				g.Exec("INSERT INTO media_loras VALUES (?,?,'ink')", image, g.A.ID)
				g.Choose(card, image, "like")
			}
			testsqlite.CutShort(t, g.DB, query)
			g.Read(func(ctx context.Context, tx *sql.Tx) error {
				if m, err := ReadMix(ctx, tx, g.A.ID, "image"); !errors.Is(err, testsqlite.ErrCut) {
					t.Errorf("read %+v, %v", m, err)
				}
				return nil
			})
		})
	}
}

func TestComparisonsDrawTheOtherModel(t *testing.T) {
	t.Parallel()
	source := Base{Prompt: "a lighthouse", Model: "a", Params: map[string]any{}}
	seen := map[string]bool{}
	rng := dreamtest.Seeded()
	for range 50 {
		for _, x := range ComparisonAxes(source, []string{"a", "b", "c", "d"}, nil, nil, Learnt{}, rng) {
			if x.Name == "model" {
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
	db, a := dreamtest.DreamStore(t)
	var m Mix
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
		if m, err = ReadMix(ctx, tx, a.ID, "image"); err != nil {
			return err
		}
		clips, err := ReadMix(ctx, tx, a.ID, "video")
		if clips.Last != "v" {
			t.Errorf("the last clip's model should be known: %q", clips.Last)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := m.Judged["model:a"]; got != (Tally{1, 3}) {
		t.Errorf("only ordinary likes and passes should count, one too similar among them, and an accept for neither: %+v", got)
	}
	if m.Made != 5 || m.Used["lora:ink"] != 5 || m.runs["a"] != 5 || m.Explored != 1 {
		t.Errorf("every Dream image of the day counts towards the spread: %+v", m)
	}
}

func TestUntriedSkipsLoRAsAlreadyInDeck(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var m Mix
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
		m, err = ReadMix(ctx, tx, a.ID, "video")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := m.Untried([]string{"waiting_lora", "busy_lora", "fresh_lora"}, dreamtest.Seeded()); got != "fresh_lora" {
		t.Fatalf("untried should skip LoRAs already on ready or generating cards, got %q (inDeck=%v)", got, m.InDeck)
	}
	if got := m.Untried([]string{"waiting_lora", "busy_lora"}, dreamtest.Seeded()); got != "" {
		t.Fatalf("untried should return empty when every unjudged LoRA is already in the deck, got %q", got)
	}
}

func TestMixWeighsLikesByGPUTime(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var m Mix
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
			run(core.EstimateAfter, "quick", "radiance", "dream", 10_000),
			run(core.EstimateAfter, "middle", "radiance", "dream", 15_000),
			run(core.EstimateAfter, "slow", "radiance", "dream", 600_000),
			run(core.EstimateAfter-1, "new", "radiance", "dream", 600_000),
			run(core.EstimateAfter, "cloud", "cloud", "dream", 600_000),
			run(core.EstimateAfter, "theirs", "radiance", "composer", 600_000),
		); err != nil {
			return err
		}
		var err error
		m, err = ReadMix(ctx, tx, a.ID, "image")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if want := map[string]float64{"quick": 1.5, "middle": 1, "slow": paceFloor}; !maps.Equal(m.pace, want) {
		t.Errorf("only models Dream has run enough on the GPU should have a pace: %v, want %v", m.pace, want)
	}
	if quick, fresh := m.Weight("quick"), m.Weight("new"); math.Abs(quick-1.5*fresh) > 1e-9 {
		t.Errorf("a model half as long again on each like should weigh less: %v and %v", quick, fresh)
	}
	// However slow, a model liked far more still leads.
	m.Judged = map[string]Tally{"model:slow": {18, 20}, "model:quick": {7, 20}}
	if slow, quick := m.Weight("slow"), m.Weight("quick"); slow <= quick {
		t.Errorf("likes should count before time: %v and %v", slow, quick)
	}
	if got := paces(map[string]float64{"only": 9}); got != nil {
		t.Errorf("one timed model has nothing to be quicker than: %v", got)
	}
}
