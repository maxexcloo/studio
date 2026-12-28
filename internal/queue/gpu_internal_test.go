package queue

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Automatic goes by who asked: a person's work gets both cards whatever its size, even beside busy
// text or with the one-card member resident, and Dream's gets one, keeping the resident member while
// its waiting images finish before the other loads. A chosen Speed or GPU Use overrides it; a video
// always gets both.
func TestGPUUsePicksAPoolsMember(t *testing.T) {
	t.Parallel()
	own := store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}
	dream := store.Job{Kind: "image", Model: "krea", Origin: "dream"}
	with := func(job store.Job, kind, speed string) store.Job {
		job.Kind, job.Speed = kind, speed
		return job
	}
	for name, c := range map[string]struct {
		job      store.Job
		use      string
		resident string
		waiting  int
		want     string
	}{
		"a person's image":                         {job: own, waiting: 1, want: "krea-fast"},
		"a person's batch of 40":                   {job: own, waiting: 40, want: "krea-fast"},
		"a person's, one-card member resident":     {job: own, resident: "krea-1card", waiting: 1, want: "krea-fast"},
		"a chat's":                                 {job: store.Job{Kind: "image", Model: "krea", Origin: "chat"}, waiting: 1, want: "krea-fast"},
		"Dream's":                                  {job: dream, waiting: 1, want: "krea-1card"},
		"Dream's few, two-card member resident":    {job: dream, resident: "krea-fast", waiting: 2, want: "krea-fast"},
		"Dream's many, two-card member resident":   {job: dream, resident: "krea-fast", waiting: 40, want: "krea-1card"},
		"Dream's video, one-card member resident":  {job: with(dream, "video", ""), resident: "krea-1card", want: "krea-fast"},
		"Dream's video":                            {job: with(dream, "video", ""), waiting: 1, want: "krea-fast"},
		"a person's Side by Side":                  {job: with(own, "image", store.SpeedSide), resident: "krea-fast", waiting: 1, want: "krea-1card"},
		"Dream's Full Speed":                       {job: with(dream, "image", store.SpeedFull), resident: "krea-1card", waiting: 1, want: "krea-fast"},
		"a person's under GPU Use Side by Side":    {job: own, use: config.GPUSideBySide, waiting: 1, want: "krea-1card"},
		"a person's video under Side by Side":      {job: with(own, "video", ""), use: config.GPUSideBySide, waiting: 1, want: "krea-fast"},
		"Dream's under GPU Use Full Speed":         {job: dream, use: config.GPUFullSpeed, resident: "krea-1card", waiting: 1, want: "krea-fast"},
		"Full Speed chosen under GPU Use one card": {job: with(own, "image", store.SpeedFull), use: config.GPUSideBySide, waiting: 1, want: "krea-fast"},
	} {
		q := &Queue{view: kreaPool(c.resident), gpuUse: c.use}
		member, side := q.member(c.job, c.waiting, 4)
		if member != c.want || side != (c.want == "krea-1card") {
			t.Errorf("%s runs on %q, side by side %v; want %q", name, member, side, c.want)
		}
	}
}

// kreaPool is a fleet whose text model is answering, with a pool of a one-card and a two-card member,
// resident naming the one loaded.
func kreaPool(resident string) *fleetView {
	view := &fleetView{
		fleet: radiance.Fleet{Models: []radiance.FleetModel{
			{ID: "writer", TP: 1, State: "resident", InFlight: 1},
			{ID: "krea-1card", TP: 1, State: "cold", LoadSeconds: 15},
			{ID: "krea-fast", TP: 2, State: "cold", LoadSeconds: 15},
		}},
		cards: map[string]radiance.Model{
			"krea":   {ID: "krea", Virtual: true, Pool: []string{"krea-1card", "krea-fast"}},
			"writer": {ID: "writer", Capabilities: radiance.Capabilities{Chat: true}},
		},
		at: time.Now(),
	}
	for i, m := range view.fleet.Models {
		if m.ID == resident {
			view.fleet.Models[i].State = "resident"
		}
	}
	return view
}

// What Activity says of a waiting job is where it would run. A person's batch stays on both cards to
// its last image, though the one-card member is resident and text is answering.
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
	batch := func(origin string, n int) []store.Job {
		jobs := make([]store.Job, n)
		for i := range jobs {
			jobs[i] = store.Job{AccountID: a.ID, Kind: "image", Model: "krea", Origin: origin, Request: []byte(`{"prompt":"gum"}`)}
		}
		jobs, err := db.CreateJobBatch(ctx, jobs, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return jobs
	}
	q := &Queue{ctx: ctx, db: db, gpuUse: config.GPUAutomatic, view: kreaPool("krea-1card")}
	for origin, want := range map[string]string{store.OriginComposer: "krea-fast", "dream": "krea-1card"} {
		jobs := batch(origin, 12)
		q.Annotate(ctx, jobs)
		for i, job := range jobs {
			placed, side := q.place(job)
			if placed.Member != want || side != (want == "krea-1card") || job.SideBySide != side {
				t.Fatalf("%s image %d runs on %q, side by side %v, shown as %v; want %q", origin, i+1, placed.Member, side, job.SideBySide, want)
			}
			if err := db.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "UPDATE jobs SET status='done' WHERE id=?", job.ID)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// Text keeps to one card while images run beside it, as Dream's do, and otherwise leaves the member
// to Radiance, as beside a person's.
func TestTextTakesOneCardBesideDreamsImages(t *testing.T) {
	t.Parallel()
	for origin, want := range map[string]string{store.OriginComposer: "krea", "dream": "krea-1card"} {
		q := &Queue{view: kreaPool(""), gpuUse: config.GPUAutomatic, placed: time.Now()}
		q.side = q.sideBySide(store.Job{Kind: "image", Model: "krea", Origin: origin})
		if got := q.textMember(t.Context(), "krea"); got != want {
			t.Errorf("beside a %s image, text asks for %q, want %q", origin, got, want)
		}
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
	// Idle server: Preload loads the member a person's image will name, though the one-card one fits
	// free memory, and honours cooldown.
	stub.fleetVal.Models[2].InFlight = 0
	q.fleetDirty = true
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 1 {
		t.Fatalf("expected 1 preload call, got %d", len(stub.loaded))
	}
	if got := <-stub.loaded; got != "krea-2" {
		t.Fatalf("preloaded %q for a person, want both cards' krea-2", got)
	}
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 0 {
		t.Fatalf("expected cooldown to suppress repeat preload")
	}
	q.Preload(radiance.WithBackground(t.Context()), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 1 {
		t.Fatalf("expected 1 preload call for background work, got %d", len(stub.loaded))
	}
	if got := <-stub.loaded; got != "krea-1" {
		t.Fatalf("preloaded %q for background work, want one card's krea-1", got)
	}
}
