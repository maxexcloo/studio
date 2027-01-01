package statistics_test

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestPerformanceAveragesSuccessfulSamples(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(t.Context())
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := range 21 {
		db.Statistics.AddSample(statistics.ModelSample{Model: "talker", Provider: provenance.ProviderRadiance, Kind: "chat", Duration: time.Duration(i) * 100 * time.Millisecond,
			TTFT: 40 * time.Millisecond, DecodeTPS: 50, PromptTokens: 10, OutputTokens: 5, Succeeded: true})
	}
	db.Statistics.AddSample(statistics.ModelSample{Model: "talker", Provider: provenance.ProviderRadiance, Kind: "chat", Duration: time.Hour})
	// Stopping writes what is still queued.
	stop()
	db.Statistics.KeepSamples(ctx)
	if _, err := db.WriteDB.ExecContext(t.Context(), `INSERT INTO model_samples(model,provider,kind,duration_ms,succeeded,created_at)
		VALUES ('old','cloud','chat',1,1,0)`); err != nil {
		t.Fatal(err)
	}
	got, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil || len(got) != 1 {
		t.Fatalf("want one model in the period, got %+v %v", got, err)
	}
	p := got[0]
	if p.Samples != 22 || p.ErrorRate != 1.0/22 || *p.MedianMs != 1000 || *p.P95Ms != 1900 ||
		*p.TTFTMs != 40 || *p.DecodeTPS != 50 || p.PrefillTPS != nil || p.PromptTokens != 210 || p.OutputTokens != 105 {
		t.Fatalf("wrong averages: %+v", p)
	}
	db.Statistics.PruneSamples(t.Context())
	var left int
	if err := db.ReadDB.QueryRowContext(t.Context(), "SELECT count(*) FROM model_samples").Scan(&left); err != nil || left != 22 {
		t.Fatalf("pruning left %d samples, %v", left, err)
	}
}

// A kind asked for all day leaves the others their whole period.
func TestPruningKeepsEachKindItsOwnSamples(t *testing.T) {
	t.Parallel()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UnixMilli()
	if _, err := db.WriteDB.ExecContext(t.Context(), `INSERT INTO model_samples(model,provider,kind,duration_ms,succeeded,created_at) VALUES ('clips','radiance','video',1,1,?1);
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50003)
		INSERT INTO model_samples(model,provider,kind,duration_ms,succeeded,created_at) SELECT 'talker','radiance','caption',1,1,?1 FROM n`, now); err != nil {
		t.Fatal(err)
	}
	db.Statistics.PruneSamples(t.Context())
	var clips, captions int
	if err := db.ReadDB.QueryRowContext(t.Context(), "SELECT count(*) FILTER (WHERE kind='video'),count(*) FILTER (WHERE kind='caption') FROM model_samples").Scan(&clips, &captions); err != nil ||
		clips != 1 || captions != 50000 {
		t.Fatalf("pruning left %d clips and %d captions, %v", clips, captions, err)
	}
}

// Requests from before a call's model and retries were kept stay, and count towards neither; a job once marked
// for a skipped Enhance keeps all else.
func TestTextCallsAreCountedFromTheirFirstRequest(t *testing.T) {
	t.Parallel()
	now := time.Now().UnixMilli()
	path := testsqlite.DatabaseBefore(t, "156",
		`INSERT INTO accounts(id,subject,name) VALUES (1,'local','Studio')`,
		`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at,enhance_skipped) VALUES
			(1,1,'image','m','{"prompt":"a pier"}','failed',1,2,1),(2,1,'image','m','{"prompt":"a reef"}','done',3,4,0)`,
		fmt.Sprintf(`INSERT INTO model_samples(model,provider,kind,duration_ms,succeeded,created_at) VALUES ('talker','radiance','title',5,1,%d)`, now))
	db, err := store.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var jobs string
	if err := db.ReadDB.QueryRowContext(t.Context(), "SELECT group_concat(id||status||request||created_at||updated_at) FROM jobs").Scan(&jobs); err != nil ||
		jobs != `1failed{"prompt":"a pier"}12,2done{"prompt":"a reef"}34` {
		t.Errorf("jobs kept %s: %v", jobs, err)
	}
	if job, err := db.Jobs.Job(t.Context(), 1, 1); err != nil || job.Status != "failed" {
		t.Errorf("job 1 reads %+v: %v", job, err)
	}
	for _, s := range []statistics.ModelSample{
		{Reason: statistics.ReasonDefault, Retries: new(0)}, {Reason: statistics.ReasonDefault, Retries: new(0)}, {Reason: statistics.ReasonDefault, Retries: new(2)},
		{Reason: statistics.ReasonOpen}, {Reason: statistics.ReasonOpen}, {Reason: statistics.ReasonAway, Retries: new(0)},
	} {
		s.Model, s.Provider, s.Kind, s.Succeeded = "talker", provenance.ProviderRadiance, "title", true
		db.Statistics.AddSample(s)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	got, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil || len(got) != 1 {
		t.Fatalf("got %+v: %v", got, err)
	}
	if p := got[0]; p.Samples != 7 || p.RetryRate != 0.25 || !slices.Equal(p.Reasons, []statistics.ModelReason{statistics.ReasonDefault, statistics.ReasonOpen, statistics.ReasonAway}) {
		t.Errorf("want 7 samples, a quarter of 4 calls retried and the usual reason first, got %+v", p)
	}
}

func TestTypicalTimesAreMediaMediansOfFinishedJobs(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(t.Context())
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := range 5 {
		db.Statistics.AddSample(statistics.ModelSample{Model: "painter", Kind: "image", Duration: time.Duration(i+1) * time.Second, Succeeded: true})
		db.Statistics.AddSample(statistics.ModelSample{Model: "talker", Kind: "chat", Duration: time.Second, Succeeded: true})
	}
	db.Statistics.AddSample(statistics.ModelSample{Model: "painter", Kind: "image", Duration: time.Hour})
	db.Statistics.AddSample(statistics.ModelSample{Model: "rare", Kind: "video", Duration: time.Second, Succeeded: true})
	stop()
	db.Statistics.KeepSamples(ctx)
	if got, err := db.Statistics.TypicalTimes(t.Context()); err != nil || len(got) != 1 || got["painter"] != 3000 {
		t.Fatalf("typical times: %v %v", got, err)
	}
}
