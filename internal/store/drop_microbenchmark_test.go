package store_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// microBenchmark's runs, waiting and ended, and its results go, and the other benchmarks' stay.
func TestMicroBenchmarkIsForgotten(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "177",
		`INSERT INTO benchmark_runs(id,suite,model,quick,requester,status,asked_at) VALUES
			(1,'microbenchmark','m',1,'max','done',5),(2,'qualitybench','m',1,'max','done',5),
			(3,'microbenchmark','m',0,'max','running',5),(4,'microbenchmark','m',0,'max','queued',5),(5,'betterbench','m',0,'max','queued',5)`,
		`INSERT INTO benchmarks(id,suite,model,provider,version,reasoning,metrics,tasks,details,ran_at) VALUES
			(1,'microbenchmark','m','radiance','','','{}','{}','{}',5),(2,'mediabench','m','radiance','','','{}','{}','{}',5)`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	runs, err := db.Statistics.BenchmarkRuns(ctx)
	if err != nil || len(runs) != 2 || runs[0].Suite != statistics.SuiteBetterBench || runs[1].Suite != statistics.SuiteQualityBench {
		t.Errorf("runs %+v: %v", runs, err)
	}
	results, err := db.Statistics.Benchmarks(ctx, "", "")
	if err != nil || len(results) != 1 || results[0].Suite != statistics.SuiteMediaBench {
		t.Errorf("results %+v: %v", results, err)
	}
}
