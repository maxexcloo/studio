package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestPerformanceAveragesSuccessfulSamples(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(t.Context())
	db, err := openTest(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := range 21 {
		db.AddSample(ModelSample{Model: "talker", Provider: ProviderRadiance, Kind: "chat", Duration: time.Duration(i) * 100 * time.Millisecond,
			TTFT: 40 * time.Millisecond, DecodeTPS: 50, PromptTokens: 10, OutputTokens: 5, Succeeded: true})
	}
	db.AddSample(ModelSample{Model: "talker", Provider: ProviderRadiance, Kind: "chat", Duration: time.Hour})
	// Stopping writes what is still queued.
	stop()
	db.KeepSamples(ctx)
	if _, err := db.write.ExecContext(t.Context(), `INSERT INTO model_samples(model,provider,kind,duration_ms,succeeded,created_at)
		VALUES ('old','cloud','chat',1,1,0)`); err != nil {
		t.Fatal(err)
	}
	got, err := db.Performance(t.Context(), 30)
	if err != nil || len(got) != 1 {
		t.Fatalf("want one model in the period, got %+v %v", got, err)
	}
	p := got[0]
	if p.Samples != 22 || p.ErrorRate != 1.0/22 || *p.MedianMs != 1000 || *p.P95Ms != 1900 ||
		*p.TTFTMs != 40 || *p.DecodeTPS != 50 || p.PrefillTPS != nil || p.PromptTokens != 210 || p.OutputTokens != 105 {
		t.Fatalf("wrong averages: %+v", p)
	}
	db.pruneSamples(t.Context())
	var left int
	if err := db.read.QueryRowContext(t.Context(), "SELECT count(*) FROM model_samples").Scan(&left); err != nil || left != 22 {
		t.Fatalf("pruning left %d samples, %v", left, err)
	}
}

func TestTypicalTimesAreMediaMediansOfFinishedJobs(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(t.Context())
	db, err := openTest(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := range 5 {
		db.AddSample(ModelSample{Model: "painter", Kind: "image", Duration: time.Duration(i+1) * time.Second, Succeeded: true})
		db.AddSample(ModelSample{Model: "talker", Kind: "chat", Duration: time.Second, Succeeded: true})
	}
	db.AddSample(ModelSample{Model: "painter", Kind: "image", Duration: time.Hour})
	db.AddSample(ModelSample{Model: "rare", Kind: "video", Duration: time.Second, Succeeded: true})
	stop()
	db.KeepSamples(ctx)
	if got, err := db.TypicalTimes(t.Context()); err != nil || len(got) != 1 || got["painter"] != 3000 {
		t.Fatalf("typical times: %v %v", got, err)
	}
}
