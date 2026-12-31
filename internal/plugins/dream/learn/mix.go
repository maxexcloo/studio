// Package learn reads what an account's verdicts teach Dream: how models and LoRAs fare, which liked results
// new work may build on, and what is worth comparing next.
package learn

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Dream's model and LoRA mix. Dream is Studio's testing bed, so models newly added or little run go
// first (testShare). Otherwise each weighs by its like rate squared over Dream's latest judged
// results, a model's for the GPU time its runs take, less its share of Dream's latest results of the
// kind, and exploring favours what Dream has run and liked least.
const (
	judgedResults = 200
	spreadResults = 20
	// spreadFloor is the least weight a model keeps however much of the latest results it made.
	spreadFloor = .2
	// A LoRA's weight falls with each of the latest results that loaded it, down to loraFloor, and to
	// deckShare of what is left while an unseen card already loads it.
	loraFloor = .05
	deckShare = .25
	// A LoRA is overused once OverusedAfter of the latest results load it, or one fewer beside an
	// unseen card: a taste idea made as its basis was leaves it off.
	OverusedAfter = 4
	// A model is under test until Dream has run it testRuns times over runDays, or twice that where it
	// joined the Library within newDays (untested). Those under test take testShare of draws, but none
	// that made testCeiling of the latest results.
	testShare   = .6
	testCeiling = .5
	newDays     = 30
	newWeight   = 3
	// A model liked less than poorRate of at least poorAfter judged results is only experimented with
	// (experimentShare).
	poorAfter = 8
	poorRate  = .3
	// What comparisons taught of a model multiplies its weight by scoreFloor to scoreCeiling, so one
	// often compared can't crowd out models liked more.
	scoreFloor   = .25
	scoreCeiling = 3.0
	// lastClipWeight is the weight left to the model of Dream's last clip, so consecutive clips change model.
	lastClipWeight = .25
	runDays        = 30
	// A model's likes count by the time they take: one twice as quick as the kind's middle model weighs
	// twice as much, within paceFloor and paceCeiling so a slow one liked far more still leads.
	paceFloor   = .5
	paceCeiling = 2.0
)

// spreadDays is how far back the latest results of a kind go: clips are few in a day.
var spreadDays = map[string]int{"image": 1, "video": 7}

// testRuns is how many runs over runDays try a model of a kind out.
var testRuns = map[string]int{"image": 20, "video": 6}

// experimentShare is how often exploring another model tries one the person has liked poorly, by
// Exploration.
var experimentShare = map[string]float64{"familiar": .15, "balanced": .3, "exploratory": .5}

// Tally is how many of a model's or LoRA's judged results were liked.
type Tally struct{ Liked, Total int }

// rate is the like rate by Laplace's rule, so an untried model or LoRA starts at one half.
func (t Tally) rate() float64 { return float64(t.Liked+1) / float64(t.Total+2) }

func (t Tally) Poor() bool {
	return t.Total >= poorAfter && float64(t.Liked)/float64(t.Total) < poorRate
}

// Mix is what Dream's latest results of one kind say of its models ("model:<id>") and LoRAs
// ("lora:<name>").
type Mix struct {
	Judged map[string]Tally
	Kind   string
	// Used counts each model and LoRA among Dream's latest results of the kind (spreadDays), of made.
	Used map[string]int
	Made int
	// runs counts Dream's jobs on each model over runDays.
	runs map[string]int
	// Added is when each model joined the Library or was last turned back on, in Unix milliseconds.
	Added map[string]int64
	// InDeck holds LoRAs already loaded on an unseen ready, pending or generating card of this kind,
	// on any side of a comparison.
	InDeck map[string]bool
	// Last is the model of Dream's last clip.
	Last string
	// Keep is the model of an unfinished Radiance run of the kind.
	Keep string
	// Explored counts the explore cards made, which take turns over what they explore.
	Explored int
	Lean     Leaning
	// Quality is what each model keeps of its weight for Dream's own checks of its images
	// (qualityWeights), read only with quality-steering.
	Quality map[string]float64
	// pace is what each model's weight is multiplied by for how long its runs take (paces).
	pace map[string]float64
}

// Leaning is how much the person's Taste favours each model and LoRA, by its own references and
// those naming its family, traits or role; Dream never uses one at 0.
type Leaning struct {
	Steering taste.Steering
	Facts    taste.Facts
}

func (l Leaning) of(key string) float64 {
	kind, id, _ := strings.Cut(key, ":")
	switch kind {
	case "model":
		return l.Steering.ModelLean(l.Facts, id)
	case "lora":
		return l.Steering.LoRALean(l.Facts, id)
	}
	return 1
}

func (l Leaning) Allows(key string) bool { return l.of(key) > 0 }

// ReadLeaning reads the account's Taste steering for Dream and the facts its references match.
func (s *Service) ReadLeaning(ctx context.Context, account int64) (Leaning, error) {
	steering, err := s.Taste().Steering(ctx, account, "dream")
	if err != nil {
		return Leaning{}, err
	}
	facts, err := s.Taste().Facts(ctx)
	return Leaning{steering, facts}, err
}

// ReadMix reads the mix for an account's kind. Judged results are the person's own likes and
// dislikes of ordinary cards (an accepted result counts for neither): comparisons and series are alike by design. A
// pass as too similar or a glitch, theirs or Dream's own, counts against the model and LoRAs that keep making them, but for a picture Dream
// made again, whose place the next one takes.
func ReadMix(ctx context.Context, tx *sql.Tx, account int64, kind string) (Mix, error) {
	m := Mix{Kind: kind, Judged: map[string]Tally{}, Used: map[string]int{}, runs: map[string]int{}, InDeck: map[string]bool{}}
	rows, err := tx.QueryContext(ctx, `SELECT x.model,dm.choice='like',(SELECT json_group_array(l.name) FROM media_loras l WHERE l.media_id=x.id)
		FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media x ON x.id=dm.media_id
		WHERE c.account_id=?1 AND x.account_id=?1 AND c.kind=?2 AND c.status='decided' AND dm.choice IN ('like','pass')
		AND c.source NOT IN ('comparison','series','character') AND (c.decided_by='you' OR c.pass_reason IN ('similar','glitch'))
		AND NOT EXISTS(SELECT 1 FROM dream_jobs d WHERE d.job_id=x.job_id AND d.remade)
		ORDER BY c.decided_at DESC,c.id DESC LIMIT ?3`, account, kind, judgedResults)
	if err != nil {
		return m, err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var model string
		var liked bool
		var raw []byte
		if err := rows.Scan(&model, &liked, &raw); err != nil {
			return none, err
		}
		var loras []string
		_ = json.Unmarshal(raw, &loras)
		for _, key := range append([]string{"model:" + model}, prefixed("lora:", loras)...) {
			t := m.Judged[key]
			t.Total++
			if liked {
				t.Liked++
			}
			m.Judged[key] = t
		}
		return none, nil
	}); err != nil {
		return m, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT j.model,j.request FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=? AND c.kind=? AND c.source!='character' AND NOT d.remade AND j.created_at>=? ORDER BY j.id DESC LIMIT ?`,
		account, kind, time.Now().AddDate(0, 0, -spreadDays[kind]).UnixMilli(), spreadResults)
	if err != nil {
		return m, err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var model string
		var request []byte
		if err := rows.Scan(&model, &request); err != nil {
			return none, err
		}
		m.Made++
		m.Used["model:"+model]++
		var params struct{ LoRAs any }
		_ = json.Unmarshal(request, &params)
		for _, l := range StackOf(params.LoRAs) {
			m.Used["lora:"+l.Name]++
		}
		return none, nil
	}); err != nil {
		return m, err
	}
	if kind == "video" {
		if err := tx.QueryRowContext(ctx, `SELECT j.model FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
			WHERE c.account_id=? AND c.kind='video' ORDER BY j.id DESC LIMIT 1`, account).Scan(&m.Last); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return m, err
		}
	}
	rows, err = tx.QueryContext(ctx, `SELECT j.model,count(*) FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=? AND c.kind=? AND c.source!='character' AND NOT d.remade AND j.created_at>=? GROUP BY j.model`, account, kind, time.Now().AddDate(0, 0, -runDays).UnixMilli())
	if err != nil {
		return m, err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var model string
		var n int
		err = rows.Scan(&model, &n)
		m.runs[model] = n
		return none, err
	}); err != nil {
		return m, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT j.request FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status IN ('ready','generating') AND d.active=1
		UNION ALL
		SELECT coalesce(c.inputs->'$.params','{}') FROM dream_cards c
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status='pending'
		UNION ALL
		SELECT coalesce(s.value->'$.params','{}') FROM dream_cards c, json_each(c.inputs,'$.sides') s
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status='pending' AND s.type='object'`, account, kind)
	if err != nil {
		return m, err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return none, err
		}
		var params struct{ LoRAs any }
		_ = json.Unmarshal(raw, &params)
		for _, l := range StackOf(params.LoRAs) {
			if l.Name != "" {
				m.InDeck[l.Name] = true
			}
		}
		return none, nil
	}); err != nil {
		return m, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT DISTINCT l.name FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN media m ON m.job_id=d.job_id JOIN media_loras l ON l.media_id=m.id
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status='ready' AND d.active=1 AND m.deleted_at IS NULL`, account, kind)
	if err != nil {
		return m, err
	}
	names, err := database.Collect(rows, func(rows *sql.Rows) (name string, err error) { return name, rows.Scan(&name) })
	if err != nil {
		return m, err
	}
	for _, name := range names {
		if name != "" {
			m.InDeck[name] = true
		}
	}
	seconds, err := core.ModelSeconds(ctx, tx, kind)
	if err != nil {
		return m, err
	}
	m.pace = paces(seconds)
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards WHERE account_id=? AND kind=? AND source='explore'`, account, kind).Scan(&m.Explored)
	return m, err
}

// paces is what each model's weight is multiplied by for its runs' length against the middle one's,
// so likes weigh per minute of GPU time. A model with no known length, as an untried or a cloud
// one, has none and keeps its weight.
func paces(seconds map[string]float64) map[string]float64 {
	if len(seconds) < 2 {
		return nil
	}
	sorted := slices.Sorted(maps.Values(seconds))
	middle := (sorted[(len(sorted)-1)/2] + sorted[len(sorted)/2]) / 2
	out := make(map[string]float64, len(seconds))
	for model, took := range seconds {
		out[model] = min(max(paceFloor, middle/took), paceCeiling)
	}
	return out
}

// spread is what a model or LoRA keeps of its weight after the latest results: a model loses its
// share of them, down to spreadFloor, and a LoRA rests harder the more of them loaded it and while
// an unseen card does.
func (m Mix) spread(key string) float64 {
	name, isLoRA := strings.CutPrefix(key, "lora:")
	if !isLoRA {
		if m.Made == 0 {
			return 1
		}
		return max(spreadFloor, 1-float64(m.Used[key])/float64(m.Made))
	}
	kept := max(loraFloor, 1/float64(1+m.Used[key]))
	if m.InDeck[name] {
		kept *= deckShare
	}
	return kept
}

// Overused reports whether the latest results and the deck already show a LoRA enough.
func (m Mix) Overused(name string) bool {
	n := m.Used["lora:"+name]
	return n >= OverusedAfter || m.InDeck[name] && n >= OverusedAfter-1
}

// IsNew reports whether a model joined the Library, or was turned back on, within newDays.
func (m Mix) IsNew(model string) bool {
	return m.Added[model] >= time.Now().AddDate(0, 0, -newDays).UnixMilli()
}

// untested is how much a model still wants trying: 1 for one Dream never ran, falling to 0 as its
// runs reach testRuns. A new one wants newWeight as much, over twice the runs.
func (m Mix) untested(model string) float64 {
	want, weight := cmp.Or(testRuns[m.Kind], testRuns["image"]), 1.
	if m.IsNew(model) {
		want, weight = 2*want, newWeight
	}
	return weight * max(0, 1-float64(m.runs[model])/float64(want))
}

// Weight is a model's like rate squared, so a few well liked ones outdraw a long tail, times its
// spread, the person's leaning, what its checked images leave it and how quick its runs are.
func (m Mix) Weight(model string) float64 {
	key := "model:" + model
	rate := m.Judged[key].rate()
	w := rate * rate * m.spread(key) * m.Lean.of(key)
	if kept, ok := m.Quality[model]; ok {
		w *= kept
	}
	if pace, ok := m.pace[model]; ok {
		w *= pace
	}
	return w
}

// Model keeps an unfinished run's model; else testShare of draws go to a model under test, the newest
// and least run first; else it draws one by its weight and what comparisons taught of it. The last
// clip's model keeps lastClipWeight, and models that keep poorly are passed over while any other
// remains, as explore tries those.
func (m Mix) Model(models []string, scores map[string]float64, rng *rand.Rand) string {
	if good := slices.DeleteFunc(slices.Clone(models), func(model string) bool { return m.Judged["model:"+model].Poor() }); len(good) > 0 {
		models = good
	}
	if slices.Contains(models, m.Keep) {
		return m.Keep
	}
	rested := func(model string) float64 {
		if model == m.Last {
			return lastClipWeight
		}
		return 1
	}
	testing := slices.DeleteFunc(slices.Clone(models), func(model string) bool {
		return m.untested(model) == 0 || !m.Lean.Allows("model:"+model) ||
			m.Made > 1 && float64(m.Used["model:"+model]) >= testCeiling*float64(m.Made)
	})
	if len(testing) > 0 && rng.Float64() < testShare {
		return drawn(rng, testing, func(model string) float64 {
			return m.untested(model) * m.spread("model:"+model) * m.Lean.of("model:"+model) * rested(model)
		})
	}
	return drawn(rng, models, func(model string) float64 {
		return m.Weight(model) * min(max(scoreFloor, 1+scores["model:"+model]), scoreCeiling) * (1 + m.untested(model)) * rested(model)
	})
}

// Explore draws a model other than chosen, the new, little run and less liked first. One liked
// poorly comes up for experimentShare of draws, and rests while any of the latest results is its
// own. It never draws one Taste rules out; "" without one.
func (m Mix) Explore(models []string, chosen, exploration string, rng *rand.Rand) string {
	others := slices.DeleteFunc(slices.Clone(models), func(model string) bool { return model == chosen || !m.Lean.Allows("model:"+model) })
	poor := func(model string) bool { return m.Judged["model:"+model].Poor() }
	experiments := slices.DeleteFunc(slices.Clone(others), func(model string) bool { return !poor(model) || m.Used["model:"+model] > 0 })
	others = slices.DeleteFunc(others, poor)
	if len(experiments) > 0 && rng.Float64() < cmp.Or(experimentShare[exploration], experimentShare["balanced"]) {
		others = experiments
	}
	if len(others) == 0 {
		return ""
	}
	return drawn(rng, others, func(model string) float64 {
		key := "model:" + model
		return (1 + 3*m.untested(model)) * (1.5 - m.Judged[key].rate()) * m.spread(key) * m.Lean.of(key)
	})
}

// LessLiked reports whether the person has judged a model's results and liked fewer than half.
func (m Mix) LessLiked(model string) bool {
	t := m.Judged["model:"+model]
	return t.Total >= poorAfter/2 && 2*t.Liked < t.Total
}

// Untried is a LoRA of the catalogue no judged result has loaded yet and no unseen card in the
// deck already loads, drawn evenly; "" without one.
func (m Mix) Untried(catalogue []string, rng *rand.Rand) string {
	fresh := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool {
		return m.Judged["lora:"+name].Total > 0 || m.InDeck[name] || !m.Lean.Allows("lora:"+name)
	})
	if len(fresh) == 0 {
		return ""
	}
	return fresh[rng.IntN(len(fresh))]
}

// Offers reports whether Dream may choose a LoRA itself: not one Taste rules out or leans away from,
// or one liked poorly.
func (m Mix) Offers(name string) bool {
	return m.Lean.of("lora:"+name) >= 1 && !m.Judged["lora:"+name].Poor()
}

// DrawLoRA draws a LoRA of the catalogue Dream may choose (offers). What the person liked of it, their
// leaning and by, its weight on the model, count by their square root, so a favourite leads without
// winning every time, and its rest (spread) counts whole; "" without one.
func (m Mix) DrawLoRA(catalogue []string, by func(string) float64, rng *rand.Rand) string {
	eligible := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool { return !m.Offers(name) })
	if len(eligible) == 0 {
		return ""
	}
	return drawn(rng, eligible, func(name string) float64 {
		key := "lora:" + name
		return math.Sqrt(m.Judged[key].rate()*m.Lean.of(key)*by(name)) * m.spread(key)
	})
}

// drawn picks one of items by weight; the last where every weight is zero.
func drawn[T any](rng *rand.Rand, items []T, weight func(T) float64) T {
	weights := make([]float64, len(items))
	var total float64
	for i, item := range items {
		weights[i] = weight(item)
		total += weights[i]
	}
	roll := rng.Float64() * total
	for i, w := range weights {
		if roll -= w; roll < 0 {
			return items[i]
		}
	}
	return items[len(items)-1]
}

func prefixed(prefix string, names []string) []string {
	out := make([]string, len(names))
	for i, name := range names {
		out[i] = prefix + name
	}
	return out
}
