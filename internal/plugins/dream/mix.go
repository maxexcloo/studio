package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
)

// Dream's model and LoRA mix: each weighs by its like rate squared over Dream's latest judged results,
// a model's for the GPU time its runs take, less its share of Dream's latest images, and exploring favours what Dream has run least.
const (
	judgedResults = 200
	spreadImages  = 20
	// spreadFloor is the least weight a model or LoRA keeps however much of the latest images it made.
	spreadFloor = .2
	// Dream passes over a model liked less than poorRate of at least poorAfter judged results.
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

// tally is how many of a model's or LoRA's judged results were liked.
type tally struct{ liked, total int }

// rate is the like rate by Laplace's rule, so an untried model or LoRA starts at one half.
func (t tally) rate() float64 { return float64(t.liked+1) / float64(t.total+2) }

func (t tally) poor() bool {
	return t.total >= poorAfter && float64(t.liked)/float64(t.total) < poorRate
}

// mix is what Dream's latest results of one kind say of its models ("model:<id>") and LoRAs
// ("lora:<name>").
type mix struct {
	judged map[string]tally
	// used counts each model and LoRA among Dream's latest images of the past day, of images.
	used   map[string]int
	images int
	// runs counts Dream's jobs on each model over runDays.
	runs map[string]int
	// inDeck holds LoRAs already loaded on an unseen ready, pending or generating card of this kind.
	inDeck map[string]bool
	// last is the model of Dream's last clip.
	last string
	// keep is the model of an unfinished Radiance run of the kind.
	keep string
	// explored counts the explore cards made, which take turns over what they explore.
	explored int
	lean     leaning
	// quality is what each model keeps of its weight for Dream's own checks of its images
	// (qualityWeights), read only with quality-steering.
	quality map[string]float64
	// pace is what each model's weight is multiplied by for how long its runs take (paces).
	pace map[string]float64
}

// leaning is how much the person's Taste favours each model and LoRA, by its own references and
// those naming its family, traits or role; Dream never uses one at 0.
type leaning struct {
	steering taste.Steering
	facts    taste.Facts
}

func (l leaning) of(key string) float64 {
	kind, id, _ := strings.Cut(key, ":")
	switch kind {
	case "model":
		return l.steering.ModelLean(l.facts, id)
	case "lora":
		return l.steering.LoRALean(l.facts, id)
	}
	return 1
}

func (l leaning) allows(key string) bool { return l.of(key) > 0 }

// readLeaning reads the account's Taste steering for Dream and the facts its references match.
func (s *service) readLeaning(ctx context.Context, account int64) (leaning, error) {
	steering, err := s.Taste.Steering(ctx, account, "dream")
	if err != nil {
		return leaning{}, err
	}
	facts, err := s.Taste.Facts(ctx)
	return leaning{steering, facts}, err
}

// readMix reads the mix for an account's kind. Judged results are the person's own likes and
// dislikes of ordinary cards (an accepted result counts for neither): comparisons and series are alike by design. A
// pass as too similar or a glitch, theirs or Dream's own, counts against the model and LoRAs that keep making them.
func readMix(ctx context.Context, tx *sql.Tx, account int64, kind string) (mix, error) {
	m := mix{judged: map[string]tally{}, used: map[string]int{}, runs: map[string]int{}, inDeck: map[string]bool{}}
	rows, err := tx.QueryContext(ctx, `SELECT x.model,dm.choice='like',(SELECT json_group_array(l.name) FROM media_loras l WHERE l.media_id=x.id)
		FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media x ON x.id=dm.media_id
		WHERE c.account_id=?1 AND x.account_id=?1 AND c.kind=?2 AND c.status='decided' AND dm.choice IN ('like','pass')
		AND c.source NOT IN ('comparison','series','character') AND (c.decided_by='you' OR c.pass_reason IN ('similar','glitch'))
		ORDER BY c.decided_at DESC,c.id DESC LIMIT ?3`, account, kind, judgedResults)
	if err != nil {
		return m, err
	}
	for rows.Next() {
		var model string
		var liked bool
		var raw []byte
		if err := rows.Scan(&model, &liked, &raw); err != nil {
			rows.Close()
			return m, err
		}
		var loras []string
		_ = json.Unmarshal(raw, &loras)
		for _, key := range append([]string{"model:" + model}, prefixed("lora:", loras)...) {
			t := m.judged[key]
			t.total++
			if liked {
				t.liked++
			}
			m.judged[key] = t
		}
	}
	if err := rows.Close(); err != nil {
		return m, err
	}
	if kind == "image" {
		rows, err := tx.QueryContext(ctx, `SELECT j.model,j.request FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
			WHERE c.account_id=? AND c.kind='image' AND c.source!='character' AND j.created_at>=? ORDER BY j.id DESC LIMIT ?`,
			account, time.Now().Add(-24*time.Hour).UnixMilli(), spreadImages)
		if err != nil {
			return m, err
		}
		for rows.Next() {
			var model string
			var request []byte
			if err := rows.Scan(&model, &request); err != nil {
				rows.Close()
				return m, err
			}
			m.images++
			m.used["model:"+model]++
			var params struct{ LoRAs any }
			_ = json.Unmarshal(request, &params)
			for _, l := range stackOf(params.LoRAs) {
				m.used["lora:"+l.Name]++
			}
		}
		if err := rows.Close(); err != nil {
			return m, err
		}
	} else if err := tx.QueryRowContext(ctx, `SELECT j.model FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=? AND c.kind='video' ORDER BY j.id DESC LIMIT 1`, account).Scan(&m.last); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return m, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT j.model,count(*) FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=? AND c.kind=? AND c.source!='character' AND j.created_at>=? GROUP BY j.model`, account, kind, time.Now().AddDate(0, 0, -runDays).UnixMilli())
	if err != nil {
		return m, err
	}
	for rows.Next() {
		var model string
		var n int
		if err := rows.Scan(&model, &n); err != nil {
			rows.Close()
			return m, err
		}
		m.runs[model] = n
	}
	if err := rows.Close(); err != nil {
		return m, err
	}
	deckRows, err := tx.QueryContext(ctx, `SELECT j.request FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status IN ('ready','generating') AND d.active=1
		UNION ALL
		SELECT coalesce(c.inputs->'$.params','{}') FROM dream_cards c
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status='pending'`, account, kind)
	if err != nil {
		return m, err
	}
	for deckRows.Next() {
		var raw []byte
		if err := deckRows.Scan(&raw); err != nil {
			deckRows.Close()
			return m, err
		}
		var params struct{ LoRAs any }
		_ = json.Unmarshal(raw, &params)
		for _, l := range stackOf(params.LoRAs) {
			if l.Name != "" {
				m.inDeck[l.Name] = true
			}
		}
	}
	if err := deckRows.Close(); err != nil {
		return m, err
	}
	mediaRows, err := tx.QueryContext(ctx, `SELECT DISTINCT l.name FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN media m ON m.job_id=d.job_id JOIN media_loras l ON l.media_id=m.id
		WHERE c.account_id=?1 AND c.kind=?2 AND c.status='ready' AND d.active=1 AND m.deleted_at IS NULL`, account, kind)
	if err != nil {
		return m, err
	}
	for mediaRows.Next() {
		var name string
		if err := mediaRows.Scan(&name); err != nil {
			mediaRows.Close()
			return m, err
		}
		if name != "" {
			m.inDeck[name] = true
		}
	}
	if err := mediaRows.Close(); err != nil {
		return m, err
	}
	seconds, err := modelSeconds(ctx, tx, kind)
	if err != nil {
		return m, err
	}
	m.pace = paces(seconds)
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards WHERE account_id=? AND kind=? AND source='explore'`, account, kind).Scan(&m.explored)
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

// spread is what a model or LoRA keeps of its weight after its share of the latest images, at
// least spreadFloor.
func (m mix) spread(key string) float64 {
	if m.images == 0 {
		return 1
	}
	return max(spreadFloor, 1-float64(m.used[key])/float64(m.images))
}

// weight is a model's or LoRA's like rate squared, so a few well liked ones outdraw a long tail,
// times its spread and the person's leaning, and for a model what its checked images leave it and
// how quick its runs are.
func (m mix) weight(key string) float64 {
	rate := m.judged[key].rate()
	w := rate * rate * m.spread(key) * m.lean.of(key)
	if model, ok := strings.CutPrefix(key, "model:"); ok {
		if kept, ok := m.quality[model]; ok {
			w *= kept
		}
		if pace, ok := m.pace[model]; ok {
			w *= pace
		}
	}
	return w
}

// model keeps an unfinished run's model, or else draws one by its weight and what comparisons
// taught of it, leaving the last clip's model lastClipWeight and passing over models that keep
// poorly while any other remains.
func (m mix) model(models []string, scores map[string]float64, rng *rand.Rand) string {
	if good := slices.DeleteFunc(slices.Clone(models), func(model string) bool { return m.judged["model:"+model].poor() }); len(good) > 0 {
		models = good
	}
	if slices.Contains(models, m.keep) {
		return m.keep
	}
	return drawn(rng, models, func(model string) float64 {
		w := m.weight("model:"+model) * min(max(scoreFloor, 1+scores["model:"+model]), scoreCeiling)
		if model == m.last {
			w *= lastClipWeight
		}
		return w
	})
}

// explore draws a model other than chosen by its like rate squared, those Dream ran least over runDays
// counting double so new models get tried, leaving out those that keep poorly; "" without one.
func (m mix) explore(models []string, chosen string, rng *rand.Rand) string {
	others := slices.DeleteFunc(slices.Clone(models), func(model string) bool { return model == chosen || m.judged["model:"+model].poor() })
	if len(others) == 0 {
		return ""
	}
	fewest := m.runs[others[0]]
	for _, model := range others {
		fewest = min(fewest, m.runs[model])
	}
	return drawn(rng, others, func(model string) float64 {
		rate := m.judged["model:"+model].rate()
		w := rate * rate * m.lean.of("model:"+model)
		if m.runs[model] == fewest {
			w *= 2
		}
		return w
	})
}

// untried is a LoRA of the catalogue no judged result has loaded yet and no unseen card in the
// deck already loads, drawn evenly; "" without one.
func (m mix) untried(catalogue []string, rng *rand.Rand) string {
	fresh := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool {
		return m.judged["lora:"+name].total > 0 || m.inDeck[name] || !m.lean.allows("lora:"+name)
	})
	if len(fresh) == 0 {
		return ""
	}
	return fresh[rng.IntN(len(fresh))]
}

// drawLoRA draws an eligible LoRA from catalogue weighted by its mix weight and model pairing,
// excluding poorly rated and Taste-avoided LoRAs; "" without one.
func (m mix) drawLoRA(catalogue []string, paired func(string) float64, rng *rand.Rand) string {
	eligible := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool {
		return !m.lean.allows("lora:"+name) || m.lean.of("lora:"+name) < 1 || m.judged["lora:"+name].poor()
	})
	if len(eligible) == 0 {
		return ""
	}
	if rng == nil {
		rng = rand.New(rand.NewPCG(1, 2))
	}
	return drawn(rng, eligible, func(name string) float64 {
		w := m.weight("lora:" + name)
		if paired != nil {
			w *= paired(name)
		}
		return w
	})
}

// favourite is the catalogue's LoRA the person favours most, less its share of the latest images
// and by paired, its weight on the model; "" without one they favour.
func (m mix) favourite(catalogue []string, paired func(string) float64) string {
	var name string
	var top float64
	for _, candidate := range catalogue {
		lean := m.lean.of("lora:" + candidate)
		if w := lean * m.spread("lora:"+candidate) * paired(candidate); lean > 1 && w > top {
			name, top = candidate, w
		}
	}
	return name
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
