// Package benchmark reads BetterBench, microBenchmark and QualityBench results and runs them, and
// Studio's own media tests, against Radiance.
package benchmark

import (
	"cmp"
	"encoding/json"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/store/statistics"
)

// ErrResults is a results file that measured nothing.
var ErrResults = errors.New("the results hold no measurements")

// Parse reads a results file as BetterBench, microBenchmark or QualityBench writes it, and reports
// whether it is one. QualityBench's runs with reasoning off and on each make a result.
func Parse(raw []byte) ([]statistics.BenchmarkDetails, bool, error) {
	var kind struct {
		BetterBench  string `json:"betterbench_version"`
		QualityBench string `json:"qualitybench_version"`
		// microBenchmark's own report names no version.
		Micro struct {
			Score *float64 `json:"overall_score"`
		} `json:"overall"`
	}
	if json.Unmarshal(raw, &kind) != nil {
		return nil, false, nil
	}
	switch {
	case kind.BetterBench != "":
		results, err := betterBench(raw)
		return results, true, err
	case kind.QualityBench != "":
		results, err := qualityBench(raw)
		return results, true, err
	case kind.Micro.Score != nil:
		result, err := microBenchmark(raw)
		return []statistics.BenchmarkDetails{result}, true, err
	}
	return nil, false, nil
}

func betterBench(raw []byte) ([]statistics.BenchmarkDetails, error) {
	var file struct {
		Version string `json:"betterbench_version"`
		Env     struct{ Timestamp, Model string }
		Decode  map[string][]struct {
			OK        bool
			TTFTMs    *float64 `json:"ttft_ms"`
			DecodeTPS *float64 `json:"decode_tps"`
		} `json:"single_stream"`
		Prefill []struct {
			TPS []*float64 `json:"pp_tps"`
		}
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, err
	}
	var decode, ttft, prefill []float64
	add := func(into *[]float64, value *float64) {
		if value != nil && *value > 0 {
			*into = append(*into, *value)
		}
	}
	for _, requests := range file.Decode {
		for _, r := range requests {
			if r.OK {
				add(&decode, r.DecodeTPS)
				add(&ttft, r.TTFTMs)
			}
		}
	}
	for _, depth := range file.Prefill {
		for _, tps := range depth.TPS {
			add(&prefill, tps)
		}
	}
	if len(decode)+len(prefill) == 0 {
		return nil, ErrResults
	}
	b := statistics.BenchmarkDetails{Details: raw, Benchmark: statistics.Benchmark{Suite: statistics.SuiteBetterBench, Model: file.Env.Model,
		Version: file.Version, RanAt: ranAt(file.Env.Timestamp), Metrics: statistics.BenchmarkMetrics{
			DecodeMedian: statistics.Percentile(decode, 50), DecodeAverage: statistics.Mean(decode),
			DecodeP01: statistics.Percentile(decode, 1), DecodeP99: statistics.Percentile(decode, 99),
			Prefill: statistics.Percentile(prefill, 50), TTFTMs: statistics.Percentile(ttft, 50)}}}
	return []statistics.BenchmarkDetails{b}, nil
}

func qualityBench(raw []byte) ([]statistics.BenchmarkDetails, error) {
	type score struct{ K, N float64 }
	var file struct {
		Version   string `json:"qualitybench_version"`
		Model     string
		Generated string
		Env       struct{ Date string }
		Tasks     []struct {
			ID, Label string
			Off, On   *score
		}
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, err
	}
	off, on := map[string]float64{}, map[string]float64{}
	for _, task := range file.Tasks {
		for into, s := range map[*map[string]float64]*score{&off: task.Off, &on: task.On} {
			if s != nil && s.N > 0 {
				(*into)[cmp.Or(task.Label, task.ID)] = 100 * s.K / s.N
			}
		}
	}
	if len(off)+len(on) == 0 {
		return nil, ErrResults
	}
	var results []statistics.BenchmarkDetails
	add := func(tasks map[string]float64, reasoning string) {
		if len(tasks) == 0 {
			return
		}
		var scores []float64
		for _, s := range tasks {
			scores = append(scores, s)
		}
		results = append(results, statistics.BenchmarkDetails{Details: raw, Benchmark: statistics.Benchmark{Suite: statistics.SuiteQualityBench,
			Model: file.Model, Version: file.Version, Reasoning: reasoning, Score: statistics.Mean(scores), Tasks: tasks,
			RanAt: ranAt(cmp.Or(file.Generated, file.Env.Date))}})
	}
	// A lone run sits in the off slot whichever way it reasoned, so only a pair says which is which.
	if len(on) == 0 {
		add(off, "")
	} else {
		add(off, "off")
		add(on, "on")
	}
	return results, nil
}

// microAreas are microBenchmark's categories as people read them.
var microAreas = map[string]string{
	"agentic_tools": "Tools & Agents",
	"coding_exec":   "Coding",
	"creative":      "Creative",
	"grounding":     "Grounding",
	"math_science":  "Maths & Science",
	"multilingual":  "Languages",
	"multimodal":    "Images",
	"reasoning":     "Reasoning",
	"safety":        "Safety",
}

func microBenchmark(raw []byte) (statistics.BenchmarkDetails, error) {
	var file struct {
		// Version is the upstream commit, which the sidecar's command adds.
		Version string `json:"microbenchmark_version"`
		Config  struct{ Model string }
		Overall struct {
			Score        *float64 `json:"overall_score"`
			OutputTokens *float64 `json:"mean_completion_tokens"`
			Efficiency   *float64 `json:"token_efficiency_score"`
		}
		Categories map[string]struct{ Accuracy float64 }
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return statistics.BenchmarkDetails{}, err
	}
	areas := map[string]float64{}
	for name, area := range file.Categories {
		areas[cmp.Or(microAreas[name], name)] = 100 * area.Accuracy
	}
	return statistics.BenchmarkDetails{Details: raw, Benchmark: statistics.Benchmark{Suite: statistics.SuiteMicroBenchmark, Model: file.Config.Model,
		Version: file.Version, Score: file.Overall.Score, Tasks: areas,
		Metrics: statistics.BenchmarkMetrics{OutputTokens: file.Overall.OutputTokens, Efficiency: file.Overall.Efficiency}}}, nil
}

// ranAt reads the times the two tools write, zero for any other.
func ranAt(text string) int64 {
	for _, layout := range []string{"2006-01-02T15:04:05-0700", "2006-01-02T15:04Z07:00", time.RFC3339} {
		if t, err := time.Parse(layout, text); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}
