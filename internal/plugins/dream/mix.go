package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/taste"
)

// Dream's model and LoRA mix: each weighs by its keep rate over Dream's latest judged results,
// less its share of Dream's latest images, and exploring favours what Dream has run least.
const (
	judgedResults = 200
	spreadImages  = 20
	// spreadFloor is the least weight a model or LoRA keeps however much of the latest images it made.
	spreadFloor = .2
	// Exploring passes over a model kept less than poorRate of at least poorAfter judged results.
	poorAfter = 20
	poorRate  = .3
	// lastClipWeight is the weight left to the model of Dream's last clip, so consecutive clips change model.
	lastClipWeight = .25
	runDays        = 30
)

// tally is how many of a model's or LoRA's judged results were kept.
type tally struct{ kept, total int }

// rate is the keep rate by Laplace's rule, so an untried model or LoRA starts at one half.
func (t tally) rate() float64 { return float64(t.kept+1) / float64(t.total+2) }

func (t tally) poor() bool {
	return t.total >= poorAfter && float64(t.kept)/float64(t.total) < poorRate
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
	// last is the model of Dream's last clip.
	last string
	// explored counts the explore cards made, which take turns over what they explore.
	explored int
	lean     leaning
}

// leaning is how much the person's Taste and Library LoRA ratings favour each model and LoRA;
// Dream never uses one at 0.
type leaning struct {
	steering taste.Steering
	// ratings are the account's Library LoRA ratings: star or hide.
	ratings map[string]string
}

func (l leaning) of(key string) float64 {
	kind, id, _ := strings.Cut(key, ":")
	switch kind {
	case "model":
		return l.steering.Lean("models", id)
	case "lora":
		switch w := l.steering.Lean("loras", id); l.ratings[id] {
		case "hide":
			return 0
		case "star":
			return 2 * w
		default:
			return w
		}
	}
	return 1
}

func (l leaning) allows(key string) bool { return l.of(key) > 0 }

// readLeaning reads the account's Taste steering for Dream and its Library LoRA ratings.
func (s *service) readLeaning(ctx context.Context, account int64) (leaning, error) {
	steering, err := taste.SteeringFor(ctx, s.Store, account, "dream")
	if err != nil {
		return leaning{}, err
	}
	ratings, err := library.LoRARatings(ctx, s.Store, account)
	l := leaning{steering: steering, ratings: map[string]string{}}
	for _, r := range ratings {
		l.ratings[r.Name] = *r.Rating
	}
	return l, err
}

// readMix reads the mix for an account's kind. Judged results are the person's own keeps and
// passes of ordinary cards: comparisons and series are alike by design, and a pass as too similar
// or a glitch says nothing of taste.
func readMix(ctx context.Context, tx *sql.Tx, account int64, kind string) (mix, error) {
	m := mix{judged: map[string]tally{}, used: map[string]int{}, runs: map[string]int{}}
	rows, err := tx.QueryContext(ctx, `SELECT x.model,dm.choice!='pass',(SELECT json_group_array(l.name) FROM media_loras l WHERE l.media_id=x.id)
		FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media x ON x.id=dm.media_id
		WHERE c.account_id=?1 AND x.account_id=?1 AND c.kind=?2 AND c.status='decided' AND c.decided_by='you' AND dm.choice!=''
		AND c.source NOT IN ('comparison','series') AND c.pass_reason IN ('','taste')
		ORDER BY c.decided_at DESC,c.id DESC LIMIT ?3`, account, kind, judgedResults)
	if err != nil {
		return m, err
	}
	for rows.Next() {
		var model string
		var kept bool
		var raw []byte
		if err := rows.Scan(&model, &kept, &raw); err != nil {
			rows.Close()
			return m, err
		}
		var loras []string
		_ = json.Unmarshal(raw, &loras)
		for _, key := range append([]string{"model:" + model}, prefixed("lora:", loras)...) {
			t := m.judged[key]
			t.total++
			if kept {
				t.kept++
			}
			m.judged[key] = t
		}
	}
	if err := rows.Close(); err != nil {
		return m, err
	}
	if kind == "image" {
		rows, err := tx.QueryContext(ctx, `SELECT j.model,j.request FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id JOIN jobs j ON j.id=d.job_id
			WHERE c.account_id=? AND c.kind='image' AND j.created_at>=? ORDER BY j.id DESC LIMIT ?`,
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
		WHERE c.account_id=? AND c.kind=? AND j.created_at>=? GROUP BY j.model`, account, kind, time.Now().AddDate(0, 0, -runDays).UnixMilli())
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
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards WHERE account_id=? AND kind=? AND source='explore'`, account, kind).Scan(&m.explored)
	return m, err
}

// spread is what a model or LoRA keeps of its weight after its share of the latest images, at
// least spreadFloor.
func (m mix) spread(key string) float64 {
	if m.images == 0 {
		return 1
	}
	return max(spreadFloor, 1-float64(m.used[key])/float64(m.images))
}

// weight is a model's or LoRA's keep rate times its spread and the person's leaning.
func (m mix) weight(key string) float64 { return m.judged[key].rate() * m.spread(key) * m.lean.of(key) }

// model draws a model by its weight and what comparisons taught of it, leaving the last clip's
// model lastClipWeight.
func (m mix) model(models []string, scores map[string]float64, rng *rand.Rand) string {
	weights := make([]float64, len(models))
	for i, model := range models {
		weights[i] = m.weight("model:"+model) * max(.1, 1+scores["model:"+model])
		if model == m.last {
			weights[i] *= lastClipWeight
		}
	}
	share := map[string]float64{}
	for i, s := range fair(weights) {
		share[models[i]] = s
	}
	return drawn(rng, models, func(model string) float64 { return share[model] })
}

// fair bounds each model's share of the mix, among those it may draw, to between half an even
// share and the larger of half the mix and twice an even share, so however well one keeps or the
// person leans to it, the others still take their turns.
func fair(weights []float64) []float64 {
	shares := slices.Clone(weights)
	n := 0
	for _, w := range shares {
		if w > 0 {
			n++
		}
	}
	if n < 2 {
		return shares
	}
	low, high := .5/float64(n), max(.5, 2/float64(n))
	// Clamping and renormalising a few times settles every share within its bounds.
	for range 10 {
		var total float64
		for _, w := range shares {
			total += w
		}
		for i, w := range shares {
			if w > 0 {
				shares[i] = min(high, max(low, w/total))
			}
		}
	}
	return shares
}

// explore draws a model other than chosen by its keep rate, those Dream ran least over runDays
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
		w := m.judged["model:"+model].rate() * m.lean.of("model:"+model)
		if m.runs[model] == fewest {
			w *= 2
		}
		return w
	})
}

// untried is a LoRA of the catalogue no judged result has loaded yet, drawn evenly; "" without one.
func (m mix) untried(catalogue []string, rng *rand.Rand) string {
	fresh := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool {
		return m.judged["lora:"+name].total > 0 || !m.lean.allows("lora:"+name)
	})
	if len(fresh) == 0 {
		return ""
	}
	return fresh[rng.IntN(len(fresh))]
}

// favourite is the catalogue's LoRA the person favours most, less its share of the latest images;
// "" without one they favour.
func (m mix) favourite(catalogue []string) string {
	var name string
	var top float64
	for _, candidate := range catalogue {
		lean := m.lean.of("lora:" + candidate)
		if w := lean * m.spread("lora:"+candidate); lean > 1 && w > top {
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
