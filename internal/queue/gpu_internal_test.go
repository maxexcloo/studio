package queue

import (
	"context"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Automatic gives a person's few images both cards and runs Dream's work and a large batch on one
// beside text, keeping the resident member while the work waiting finishes before the other loads.
// A chosen Speed or GPU Use overrides it; a video always gets both.
func TestGPUUsePicksAPoolsMember(t *testing.T) {
	t.Parallel()
	q := &Queue{view: &fleetView{
		fleet: radiance.Fleet{Models: []radiance.FleetModel{
			{ID: "krea-1card", TP: 1, State: "cold", LoadSeconds: 15},
			{ID: "krea-fast", TP: 2, State: "cold", LoadSeconds: 15},
		}},
		cards: map[string]radiance.Model{"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1card", "krea-fast"}}},
		at:    time.Now(),
	}, gpuUse: config.GPUAutomatic}
	pick := func(job store.Job, images, waiting int) string {
		t.Helper()
		member, _ := q.member(job, images, waiting, 4)
		return member
	}
	own := store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}
	if got := pick(own, 2, 2); got != "krea-fast" {
		t.Errorf("a person's two images run on %q", got)
	}
	if got := pick(own, 40, 40); got != "krea-1card" {
		t.Errorf("a batch of 40 runs on %q", got)
	}
	if got := pick(store.Job{Kind: "image", Model: "krea", Origin: "dream"}, 1, 1); got != "krea-1card" {
		t.Errorf("Dream's image runs on %q", got)
	}
	// Resident, the one-card member finishes two images before the two-card one would load.
	q.view.fleet.Models[0].State = "resident"
	if got := pick(own, 2, 2); got != "krea-1card" {
		t.Errorf("with the one-card member resident, two images run on %q", got)
	}
	full := own
	full.Speed = store.SpeedFull
	if got := pick(full, 2, 2); got != "krea-fast" {
		t.Errorf("Full Speed runs on %q", got)
	}
	q.gpuUse = config.GPUSideBySide
	if got := pick(store.Job{Kind: "image", Model: "krea"}, 1, 1); got != "krea-1card" {
		t.Errorf("GPU Use Side by Side runs on %q", got)
	}
	if side := q.sideBySide(store.Job{Kind: "video", Model: "krea"}, 1); side {
		t.Error("a video runs side by side")
	}
}

func TestPlaceLargeBatchNonPoolAndAnnotateBatch(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Account(ctx, "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	batchJobs := make([]store.Job, largeBatch)
	for i := range batchJobs {
		batchJobs[i] = store.Job{AccountID: a.ID, Kind: "image", Model: "solo", Origin: store.OriginComposer, Request: []byte(`{"prompt":"gum"}`)}
	}
	large, err := db.CreateJobBatch(ctx, batchJobs, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	small, err := db.CreateJobBatch(ctx, []store.Job{
		{AccountID: a.ID, Kind: "image", Model: "krea", Origin: store.OriginComposer, Request: []byte(`{"prompt":"gum"}`)},
	}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	poolBatchJobs := make([]store.Job, largeBatch)
	for i := range poolBatchJobs {
		poolBatchJobs[i] = store.Job{AccountID: a.ID, Kind: "image", Model: "krea", Origin: store.OriginComposer, Request: []byte(`{"prompt":"gum"}`)}
	}
	poolLarge, err := db.CreateJobBatch(ctx, poolBatchJobs, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	q := &Queue{
		ctx: ctx,
		db:  db,
		view: &fleetView{
			fleet: radiance.Fleet{Models: []radiance.FleetModel{
				{ID: "solo", TP: 1, State: "resident"},
				{ID: "krea-1card", TP: 1, State: "cold"},
				{ID: "krea-fast", TP: 2, State: "cold"},
			}},
			cards: map[string]radiance.Model{
				"solo": {ID: "solo"},
				"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1card", "krea-fast"}},
			},
			at: time.Now(),
		},
		gpuUse: config.GPUAutomatic,
	}
	if _, side := q.place(large[0]); !side {
		t.Fatal("a non-pool large batch under Automatic should set side = true")
	}
	if _, side := q.place(small[0]); side {
		t.Fatal("a single image under Automatic should not set side = true")
	}
	listed := []store.Job{small[0], poolLarge[0]}
	q.Annotate(ctx, listed)
	if listed[0].SideBySide {
		t.Fatal("Annotate marked a single queued image SideBySide")
	}
	if !listed[1].SideBySide {
		t.Fatal("Annotate should mark a queued large batch SideBySide")
	}
}

// Activity says a waiting job runs side by side exactly when the member it would run on does, here
// the resident one-card member, as the two-card one takes longer to load than one image to make.
func TestAnnotateMatchesTheMemberAJobRunsOn(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Account(ctx, "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := db.CreateJobBatch(ctx, []store.Job{
		{AccountID: a.ID, Kind: "image", Model: "krea", Origin: store.OriginComposer, Request: []byte(`{"prompt":"gum"}`)},
	}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	q := &Queue{ctx: ctx, db: db, gpuUse: config.GPUAutomatic, view: &fleetView{
		fleet: radiance.Fleet{Models: []radiance.FleetModel{
			{ID: "krea-1card", TP: 1, State: "resident"},
			{ID: "krea-fast", TP: 2, State: "cold", LoadSeconds: 60},
		}},
		cards: map[string]radiance.Model{"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1card", "krea-fast"}}},
		at:    time.Now(),
	}}
	placed, side := q.place(jobs[0])
	if placed.Member != "krea-1card" || !side {
		t.Fatalf("one image runs on %q, side by side %v; want the resident one-card member", placed.Member, side)
	}
	q.Annotate(ctx, jobs)
	if !jobs[0].SideBySide {
		t.Fatal("Activity isn't told the image runs side by side")
	}
}

func TestWatchHoldCancelsAndWaitsBeforeMutating(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		ctx, stop := context.WithCancelCause(t.Context())
		defer stop(nil)
		r := &Reporter{
			queue: &Queue{},
			run:   &run{job: store.Job{Status: "queued"}},
		}
		inReason := make(chan struct{})
		cleanup := r.watchHold(ctx, stop, func(wctx context.Context) (string, string) {
			close(inReason)
			<-wctx.Done()
			return "Loading Model", "load failed"
		}, false)
		time.Sleep(HoldPoll)
		<-inReason
		cleanup()
		if r.run.job.Waiting != "" || r.failedLoads != 0 {
			t.Fatalf("watchHold mutated state after cleanup: waiting=%q failedLoads=%d", r.run.job.Waiting, r.failedLoads)
		}
		if ctx.Err() != nil {
			t.Fatalf("watchHold cancelled parent context on cleanup: %v", ctx.Err())
		}
	})
}

type stubPreloader struct {
	fleetVal radiance.Fleet
	cardsVal map[string]radiance.Model
	loaded   chan string
}

func (s *stubPreloader) Run(context.Context, store.Job, *Reporter) error { return nil }
func (s *stubPreloader) Cancel(context.Context, store.Job) error         { return nil }
func (s *stubPreloader) fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	return s.fleetVal, s.cardsVal, nil
}
func (s *stubPreloader) preload(_ context.Context, model string) error {
	s.loaded <- model
	return nil
}
func (s *stubPreloader) invalidateFleet() {}

func TestPreloadResolvesPoolAndSkipsBusyServer(t *testing.T) {
	t.Parallel()
	stub := &stubPreloader{
		fleetVal: radiance.Fleet{
			Models: []radiance.FleetModel{
				{ID: "krea-1", TP: 1, State: "cold", Charge: 4 << 30},
				{ID: "krea-2", TP: 2, State: "cold", Charge: 8 << 30},
				{ID: "other", TP: 1, State: "resident", InFlight: 1},
			},
			Cards: []radiance.FleetCard{{Card: 0, FreeBytes: 10 << 30}, {Card: 1, FreeBytes: 10 << 30}},
		},
		cardsVal: map[string]radiance.Model{
			"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1", "krea-2"}},
		},
		loaded: make(chan string, 4),
	}
	q := &Queue{ctx: t.Context(), providers: map[string]Provider{"image": stub}, active: map[int64]*run{}, preloaded: map[string]time.Time{}}
	// Busy server: Preload must skip.
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 0 {
		t.Fatalf("preloaded while another model was in flight: %q", <-stub.loaded)
	}
	// Idle server: Preload resolves pool "krea" to a fitting concrete member and honours cooldown.
	stub.fleetVal.Models[2].InFlight = 0
	q.fleetDirty = true
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 1 {
		t.Fatalf("expected 1 preload call, got %d", len(stub.loaded))
	}
	if got := <-stub.loaded; got != "krea-1" {
		t.Fatalf("preloaded %q, want concrete member krea-1", got)
	}
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 0 {
		t.Fatalf("expected cooldown to suppress repeat preload")
	}
}
