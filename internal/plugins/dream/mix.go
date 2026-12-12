package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"time"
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

// weight is a model's or LoRA's keep rate times its spread.
func (m mix) weight(key string) float64 { return m.judged[key].rate() * m.spread(key) }

// model draws a model by its weight and what comparisons taught of it, leaving the last clip's
// model lastClipWeight.
func (m mix) model(models []string, scores map[string]float64, rng *rand.Rand) string {
	return drawn(rng, models, func(model string) float64 {
		w := m.weight("model:"+model) * max(.1, 1+scores["model:"+model])
		if model == m.last {
			w *= lastClipWeight
		}
		return w
	})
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
		w := m.judged["model:"+model].rate()
		if m.runs[model] == fewest {
			w *= 2
		}
		return w
	})
}

// untried is a LoRA of the catalogue no judged result has loaded yet, drawn evenly; "" without one.
func (m mix) untried(catalogue []string, rng *rand.Rand) string {
	fresh := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool { return m.judged["lora:"+name].total > 0 })
	if len(fresh) == 0 {
		return ""
	}
	return fresh[rng.IntN(len(fresh))]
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
