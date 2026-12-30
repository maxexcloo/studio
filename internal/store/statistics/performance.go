// Package statistics holds what Studio measures: how long models take and how often they fail, what
// their benchmarks scored, and what each account has made and how much room it takes.
package statistics

import (
	"cmp"
	"context"
	"database/sql"
	"log/slog"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Store is what the database holds of these.
type Store struct {
	db *database.DB
	// samples holds how requests ran until KeepSamples writes them.
	samples chan ModelSample
}

// New is the statistics of db.
func New(db *database.DB) *Store {
	return &Store{db: db, samples: make(chan ModelSample, 256)}
}

// ModelSample is how one finished request ran. A zero measurement is unknown.
type ModelSample struct {
	Model    string
	Provider provenance.Provider
	// Kind is a job's kind; for a request outside the queue, the text job it does (title, enhance…),
	// else chat, embed or mask.
	Kind string
	// Duration leaves out Load, the wait for the model to load, where that is known.
	Duration, Load time.Duration
	// TTFT is the time to a streamed reply's first token, and FirstAnswer to its first visible
	// answer token when reasoning preceded it.
	TTFT, FirstAnswer          time.Duration
	PromptTokens, OutputTokens int
	// CachedTokens are the prompt tokens a provider's prefix cache held.
	CachedTokens int
	// PrefillTPS and DecodeTPS are the tokens read and written a second.
	PrefillTPS, DecodeTPS float64
	Succeeded             bool
	// Reason is why a text request's model was chosen, and Retries, on a text call's first request
	// alone, how many more the call took.
	Reason  ModelReason
	Retries *int
	At      time.Time
}

// ModelReason is why a text call's model was chosen.
type ModelReason string

const (
	// ReasonNamed is the model the person, chat or setting that asked names.
	ReasonNamed ModelReason = "named"
	// ReasonAccount is the account's own default, Settings › Models.
	ReasonAccount ModelReason = "account"
	// ReasonDefault is Studio's default, Administration › Models.
	ReasonDefault ModelReason = "default"
	// ReasonReady is the best model ready, with none chosen or the one chosen gone.
	ReasonReady ModelReason = "ready"
	// ReasonAway is Studio's Background Text model.
	ReasonAway ModelReason = "away"
	// ReasonDream is the one model Dream writes with whether or not anyone is here.
	ReasonDream ModelReason = "dream"
	// ReasonFallback is a preset's fallback model, whose own failed or refused.
	ReasonFallback ModelReason = "fallback"
	// ReasonIdle is a Radiance model open with nothing to do, for Chat's chores.
	ReasonIdle ModelReason = "idle"
	// ReasonOpen is a model open on Radiance while the one wanted couldn't answer.
	ReasonOpen ModelReason = "open"
	// ReasonRefused is the uncensored version of a model that refused.
	ReasonRefused ModelReason = "refused"
	// ReasonUncensored is a default's uncensored version, for an account that prefers it.
	ReasonUncensored ModelReason = "uncensored"
	// ReasonVision is a model chosen as it reads images.
	ReasonVision ModelReason = "vision"
)

// Choices lists every ModelReason.
func (ModelReason) Choices() []ModelReason {
	return []ModelReason{ReasonNamed, ReasonAccount, ReasonDefault, ReasonAway, ReasonDream, ReasonFallback, ReasonIdle, ReasonOpen, ReasonReady, ReasonRefused, ReasonUncensored, ReasonVision}
}

// Samples older than sampleDays, and all but the newest maxSamples, are pruned.
const (
	sampleDays = 30
	maxSamples = 50000
)

// AddSample queues a sample for KeepSamples to write. It never waits: a sample that finds the
// queue full is dropped. A nil Store drops them all.
func (s *Store) AddSample(sample ModelSample) {
	if s == nil {
		return
	}
	if sample.At.IsZero() {
		sample.At = time.Now()
	}
	select {
	case s.samples <- sample:
	default:
	}
}

// KeepSamples writes queued samples and prunes old ones until ctx ends, then writes what is left.
func (s *Store) KeepSamples(ctx context.Context) {
	prune := time.NewTicker(time.Hour)
	defer prune.Stop()
	s.pruneSamples(ctx)
	for {
		select {
		case <-ctx.Done():
			s.writeSamples(context.WithoutCancel(ctx), nil)
			return
		case <-prune.C:
			s.pruneSamples(ctx)
		case sample := <-s.samples:
			s.writeSamples(context.WithoutCancel(ctx), []ModelSample{sample})
		}
	}
}

// writeSamples writes batch and whatever else is queued in one transaction.
func (s *Store) writeSamples(ctx context.Context, batch []ModelSample) {
	for len(s.samples) > 0 {
		batch = append(batch, <-s.samples)
	}
	if len(batch) == 0 {
		return
	}
	ms := func(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		for _, m := range batch {
			if _, err := tx.ExecContext(ctx, `INSERT INTO model_samples
				(model,provider,kind,duration_ms,ttft_ms,first_answer_ms,prompt_tokens,output_tokens,cached_tokens,prefill_tps,decode_tps,load_ms,succeeded,created_at,reason,retries)
				VALUES (?,?,?,?,nullif(?,0),nullif(?,0),nullif(?,0),nullif(?,0),nullif(?,0),nullif(?,0),nullif(?,0),nullif(?,0),?,?,?,?)`,
				m.Model, m.Provider, m.Kind, m.Duration.Milliseconds(), ms(m.TTFT), ms(m.FirstAnswer), m.PromptTokens, m.OutputTokens, m.CachedTokens,
				m.PrefillTPS, m.DecodeTPS, ms(m.Load), m.Succeeded, m.At.UnixMilli(), m.Reason, m.Retries); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		slog.Warn("record model performance", "error", err)
	}
}

func (s *Store) pruneSamples(ctx context.Context) {
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM model_samples WHERE created_at<?
			OR id<=(SELECT max(id) FROM model_samples)-?`, time.Now().AddDate(0, 0, -sampleDays).UnixMilli(), maxSamples)
		return err
	})
	if err != nil && ctx.Err() == nil {
		slog.Warn("prune model performance", "error", err)
	}
}

// ModelPerformance averages a model's samples of one kind. Failed requests count only towards
// ErrorRate; a measurement no sample has is left out.
type ModelPerformance struct {
	Model string `json:"model"`
	// ModelName is the model as people read it, which the API fills in.
	ModelName string              `json:"modelName"`
	Provider  provenance.Provider `json:"provider"`
	Kind      string              `json:"kind"`
	Samples   int                 `json:"samples"`
	// ErrorRate is the share of samples that failed, from 0 to 1.
	ErrorRate float64 `json:"errorRate"`
	// RetryRate is the share of text calls starting with this model that took another request, of
	// it or of another model, from 0 to 1.
	RetryRate float64 `json:"retryRate,omitempty"`
	// Reasons are why text calls came to this model, the most usual first.
	Reasons       []ModelReason `json:"reasons,omitempty"`
	MedianMs      *float64      `json:"medianMs,omitempty"`
	P95Ms         *float64      `json:"p95Ms,omitempty"`
	TTFTMs        *float64      `json:"ttftMs,omitempty"`
	FirstAnswerMs *float64      `json:"firstAnswerMs,omitempty"`
	LoadMs        *float64      `json:"loadMs,omitempty"`
	PrefillTPS    *float64      `json:"prefillTps,omitempty"`
	DecodeTPS     *float64      `json:"decodeTps,omitempty"`
	PromptTokens  int64         `json:"promptTokens"`
	OutputTokens  int64         `json:"outputTokens"`
	CachedTokens  int64         `json:"cachedTokens"`
}

// Performance averages the last days' samples by model and kind.
func (s *Store) Performance(ctx context.Context, days int) ([]ModelPerformance, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT model,provider,kind,succeeded,duration_ms,ttft_ms,first_answer_ms,load_ms,prefill_tps,decode_tps,
		coalesce(prompt_tokens,0),coalesce(output_tokens,0),coalesce(cached_tokens,0),reason,retries FROM model_samples WHERE created_at>=?`, time.Now().AddDate(0, 0, -days).UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// One row a model and kind: a cloud chat model's samples come under either provider.
	type key struct{ model, kind string }
	type group struct {
		ModelPerformance
		failed, calls, retried                                 int
		reasons                                                map[ModelReason]int
		durations, ttfts, firstAnswers, loads, prefill, decode []float64
	}
	groups := map[key]*group{}
	for rows.Next() {
		var k key
		var provider provenance.Provider
		var succeeded bool
		var duration float64
		var ttft, firstAnswer, load, prefill, decode sql.NullFloat64
		var prompt, output, cached int64
		var reason ModelReason
		var retries *int
		if err := rows.Scan(&k.model, &provider, &k.kind, &succeeded, &duration, &ttft, &firstAnswer, &load, &prefill, &decode, &prompt, &output, &cached, &reason, &retries); err != nil {
			return nil, err
		}
		g := groups[k]
		if g == nil {
			g = &group{ModelPerformance: ModelPerformance{Model: k.model, Provider: provider, Kind: k.kind}, reasons: map[ModelReason]int{}}
			groups[k] = g
		}
		g.Samples++
		if reason != "" {
			g.reasons[reason]++
		}
		if retries != nil {
			g.calls++
			if *retries > 0 {
				g.retried++
			}
		}
		if !succeeded {
			g.failed++
			continue
		}
		g.PromptTokens += prompt
		g.OutputTokens += output
		g.CachedTokens += cached
		g.durations = append(g.durations, duration)
		for _, m := range []struct {
			value sql.NullFloat64
			into  *[]float64
		}{{ttft, &g.ttfts}, {firstAnswer, &g.firstAnswers}, {load, &g.loads}, {prefill, &g.prefill}, {decode, &g.decode}} {
			if m.value.Valid {
				*m.into = append(*m.into, m.value.Float64)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]ModelPerformance, 0, len(groups))
	for _, g := range groups {
		p := g.ModelPerformance
		p.ErrorRate = float64(g.failed) / float64(p.Samples)
		if g.calls > 0 {
			p.RetryRate = float64(g.retried) / float64(g.calls)
		}
		p.Reasons = slices.SortedFunc(maps.Keys(g.reasons), func(a, b ModelReason) int {
			return cmp.Or(g.reasons[b]-g.reasons[a], strings.Compare(string(a), string(b)))
		})
		p.MedianMs, p.P95Ms = Percentile(g.durations, 50), Percentile(g.durations, 95)
		p.TTFTMs, p.FirstAnswerMs, p.LoadMs, p.PrefillTPS, p.DecodeTPS = Mean(g.ttfts), Mean(g.firstAnswers), Mean(g.loads), Mean(g.prefill), Mean(g.decode)
		out = append(out, p)
	}
	slices.SortFunc(out, func(a, b ModelPerformance) int {
		return strings.Compare(a.Model+"\x00"+a.Kind+string(a.Provider), b.Model+"\x00"+b.Kind+string(b.Provider))
	})
	return out, nil
}

// TypicalTimes is each media model's median time for a finished job over the last 30 days, in
// milliseconds, for models with at least five.
func (s *Store) TypicalTimes(ctx context.Context) (map[string]float64, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT model,duration_ms FROM model_samples WHERE succeeded
		AND kind IN ('image','video','audio','upscale') AND created_at>=?`, time.Now().AddDate(0, 0, -sampleDays).UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	durations := map[string][]float64{}
	for rows.Next() {
		var model string
		var duration float64
		if err := rows.Scan(&model, &duration); err != nil {
			return nil, err
		}
		durations[model] = append(durations[model], duration)
	}
	times := map[string]float64{}
	for model, d := range durations {
		if len(d) >= 5 {
			times[model] = *Percentile(d, 50)
		}
	}
	return times, rows.Err()
}

// TypicalTime is one media model's median finished job time over the last 30 days in milliseconds,
// or 0 when fewer than five samples exist.
func (s *Store) TypicalTime(ctx context.Context, model string) (float64, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT duration_ms FROM model_samples WHERE model=? AND succeeded
		AND kind IN ('image','video','audio','upscale') AND created_at>=?`, model, time.Now().AddDate(0, 0, -sampleDays).UnixMilli())
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var durations []float64
	for rows.Next() {
		var duration float64
		if err := rows.Scan(&duration); err != nil {
			return 0, err
		}
		durations = append(durations, duration)
	}
	if err := rows.Err(); err != nil || len(durations) < 5 {
		return 0, err
	}
	return *Percentile(durations, 50), nil
}

// Mean is the average of values, nil without any.
func Mean(values []float64) *float64 {
	if len(values) == 0 {
		return nil
	}
	total := 0.0
	for _, v := range values {
		total += v
	}
	total /= float64(len(values))
	return &total
}

// Percentile is the pth percentile of values, interpolated between the nearest two, nil without any.
func Percentile(values []float64, p float64) *float64 {
	if len(values) == 0 {
		return nil
	}
	sorted := slices.Sorted(slices.Values(values))
	at := p / 100 * float64(len(sorted)-1)
	low := int(math.Floor(at))
	value := sorted[low]
	if low+1 < len(sorted) {
		value += (sorted[low+1] - value) * (at - float64(low))
	}
	return &value
}

// LastSampled is when a request of each kind last succeeded, over the samples kept (sampleDays).
func (s *Store) LastSampled(ctx context.Context, kinds ...string) (map[string]time.Time, error) {
	out := map[string]time.Time{}
	for _, kind := range kinds {
		var at sql.NullInt64
		if err := s.db.ReadDB.QueryRowContext(ctx, "SELECT max(created_at) FROM model_samples WHERE kind = ? AND succeeded", kind).Scan(&at); err != nil {
			return nil, err
		}
		if at.Valid {
			out[kind] = time.UnixMilli(at.Int64)
		}
	}
	return out, nil
}
