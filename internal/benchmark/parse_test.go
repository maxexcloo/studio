package benchmark

import (
	"maps"
	"testing"

	"github.com/maxexcloo/studio/internal/store/statistics"
)

// microBenchmarkFile is a microBenchmark report cut to two of its categories, with the version the
// sidecar's command adds.
const microBenchmarkFile = `{"config":{"allow_exec":true,"extra":{},"label":"talker","manifest":"b2308f7b","max_tokens":null,"model":"talker","seeds":[42],"temperature":1.0,"total":16,"version":1},
	"overall":{"n":16,"accuracy":0.6875,"pairs":8,"cutoffs":1,"completion_tokens":49152,"domain_macro":0.4,"overall_score":39.29,"mean_completion_tokens":3072,"token_efficiency_score":9.82},
	"domains":{"code_repair":{"n":2,"accuracy":0.5}},
	"categories":{"coding_exec":{"n":14,"accuracy":0.785714,"mean_wall_s":4.1},"creative":{"n":2,"accuracy":0}},
	"microbenchmark_version":"92589d6"}`

func TestParseReadsMicroBenchmark(t *testing.T) {
	t.Parallel()
	results, known, err := Parse([]byte(microBenchmarkFile))
	if err != nil || !known || len(results) != 1 {
		t.Fatalf("results %+v, known %v, %v", results, known, err)
	}
	b := results[0]
	if b.Suite != statistics.SuiteMicroBenchmark || b.Model != "talker" || b.Version != "92589d6" || *b.Score != 39.29 ||
		*b.Metrics.OutputTokens != 3072 || *b.Metrics.Efficiency != 9.82 || !maps.Equal(b.Tasks, map[string]float64{"Coding": 78.5714, "Creative": 0}) {
		t.Fatalf("result %+v", b)
	}
}
