package store_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Smoke Test's runs, waiting and ended, go, and the other benchmarks' go on.
func TestSmokeTestIsForgotten(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "178",
		`INSERT INTO benchmark_runs(id,suite,model,quick,requester,status,asked_at,load_seconds,seconds,bytes) VALUES
			(1,'media','m',1,'max','done',5,1.5,2.5,9),(2,'mediabench','m',1,'max','done',5,0,0,0),
			(3,'media','m',0,'max','running',5,0,0,0),(4,'media','m',0,'max','queued',5,0,0,0),(5,'mediabench','next',0,'max','queued',5,0,0,0)`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	runs, err := db.Statistics.BenchmarkRuns(ctx)
	if err != nil || len(runs) != 2 || runs[0].ID != 5 || runs[1].ID != 2 {
		t.Errorf("runs %+v: %v", runs, err)
	}
	if next, err := db.Statistics.StartBenchmarkRun(ctx); err != nil || next.Suite != statistics.SuiteMediaBench || next.Model != "next" {
		t.Errorf("then runs %+v: %v", next, err)
	}
}
