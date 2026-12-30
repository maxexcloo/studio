package queue_test

import (
	"context"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

type gatedProvider struct {
	started  chan int64
	release  chan struct{}
	inFlight atomic.Int32
	peak     atomic.Int32
}

func (g *gatedProvider) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	reporter.Submitted()
	n := g.inFlight.Add(1)
	defer g.inFlight.Add(-1)
	for cur := g.peak.Load(); n > cur && !g.peak.CompareAndSwap(cur, n); cur = g.peak.Load() {
	}
	g.started <- job.ID
	select {
	case <-g.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (g *gatedProvider) Cancel(context.Context, jobs.Job) error { return nil }

func TestLimitRunsCapsInFlightPerRoute(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		dir := t.TempDir()
		db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
		if err != nil {
			t.Fatal(err)
		}
		hub := events.New()
		files, err := media.New(filepath.Join(dir, "studio"), db, hub)
		if err != nil {
			t.Fatal(err)
		}
		upscale := &gatedProvider{started: make(chan int64, 4), release: make(chan struct{})}
		audio := &gatedProvider{started: make(chan int64, 4), release: make(chan struct{})}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"upscale": upscale, "audio": audio})
		q.LimitRuns(queue.RunLimits{Upscale: 1, Audio: 1, Cloud: 2})
		defer func() {
			cancel()
			q.Wait()
			db.Close()
		}()
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		u1, err := q.Admit(ctx, account, jobs.Job{Kind: "upscale", Model: "up", Request: []byte(`{}`)})
		if err != nil {
			t.Fatal(err)
		}
		u2, err := q.Admit(ctx, account, jobs.Job{Kind: "upscale", Model: "up", Request: []byte(`{}`)})
		if err != nil {
			t.Fatal(err)
		}
		a1, err := q.Admit(ctx, account, jobs.Job{Kind: "audio", Model: "music", Request: []byte(`{"prompt":"rain"}`)})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if got := <-upscale.started; got != u1.ID {
			t.Fatalf("first upscale = %d, want %d", got, u1.ID)
		}
		if got := <-audio.started; got != a1.ID {
			t.Fatalf("audio should run alongside capped upscale, got %d want %d", got, a1.ID)
		}
		if upscale.inFlight.Load() != 1 || upscale.peak.Load() != 1 {
			t.Fatalf("upscale cap exceeded: inFlight=%d peak=%d", upscale.inFlight.Load(), upscale.peak.Load())
		}
		if got, _ := db.Jobs.Job(ctx, account.ID, u2.ID); got.Status != "queued" {
			t.Fatalf("second upscale should wait queued, got %s", got.Status)
		}
		// Releasing the first upscale starts the second in queue order.
		upscale.release <- struct{}{}
		synctest.Wait()
		if got := <-upscale.started; got != u2.ID {
			t.Fatalf("second upscale = %d, want %d", got, u2.ID)
		}
		close(upscale.release)
		close(audio.release)
		synctest.Wait()
	})
}

// queuedDreamVideo is a video Radiance holds in its queue, hasn't taken while its model loads, or
// has run for four minutes to progress.
type queuedDreamVideo struct {
	untaken   bool
	progress  int
	waiting   chan struct{}
	cancelled atomic.Bool
}

func (v *queuedDreamVideo) Run(ctx context.Context, _ jobs.Job, reporter *queue.Reporter) error {
	if !v.untaken {
		if _, err := reporter.Submit(func(context.Context) (string, error) { return "vid-1", nil }); err != nil {
			return err
		}
		if v.progress > 0 {
			time.Sleep(4 * time.Minute)
			if err := reporter.Progress(v.progress); err != nil {
				return err
			}
		} else {
			reporter.Waiting()
		}
	}
	select {
	case v.waiting <- struct{}{}:
	default:
	}
	<-ctx.Done()
	return ctx.Err()
}

func (v *queuedDreamVideo) Cancel(context.Context, jobs.Job) error {
	v.cancelled.Store(true)
	return nil
}

// Dream's video gives way to a person's work unless its progress says it ends within a minute.
func TestDreamVideoYieldsToOwnWork(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		untaken  bool
		progress int
		yields   bool
	}{{false, 0, true}, {true, 0, true}, {false, 10, true}, {false, 95, false}} {
		synctest.Test(t, func(t *testing.T) { dreamVideoYields(t, c.untaken, c.progress, c.yields) })
	}
}

func dreamVideoYields(t *testing.T, untaken bool, progress int, yields bool) {
	{
		ctx, cancel := context.WithCancel(t.Context())
		dir := t.TempDir()
		db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
		if err != nil {
			t.Fatal(err)
		}
		hub := events.New()
		files, err := media.New(filepath.Join(dir, "studio"), db, hub)
		if err != nil {
			t.Fatal(err)
		}
		video := &queuedDreamVideo{untaken: untaken, progress: progress, waiting: make(chan struct{}, 1)}
		image := &gatedProvider{started: make(chan int64, 2), release: make(chan struct{})}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"video": video, "image": image})
		defer func() {
			close(image.release)
			cancel()
			q.Wait()
			db.Close()
		}()
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		dream, err := q.Admit(ctx, account, jobs.Job{Kind: "video", Model: "clip", Origin: "dream", Request: []byte(`{"prompt":"a creek"}`)})
		if err != nil {
			t.Fatal(err)
		}
		<-video.waiting
		synctest.Wait()
		own, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "flux", Origin: provenance.OriginComposer, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if !yields {
			if got, _ := db.Jobs.Job(ctx, account.ID, dream.ID); got.Status != "running" || video.cancelled.Load() {
				t.Fatalf("Dream's nearly finished video should run on: %+v", got)
			}
			return
		}
		if got := <-image.started; got != own.ID {
			t.Fatalf("own job = %d, want %d", got, own.ID)
		}
		if !untaken && !video.cancelled.Load() {
			t.Fatal("Dream's queued video should have cancelled at Radiance to yield")
		}
		if got, _ := db.Jobs.Job(ctx, account.ID, dream.ID); got.Status != "queued" || got.RadianceID != "" {
			t.Fatalf("Dream's yielded video should be back in Studio's queue: %+v", got)
		}
	}
}

// Dream's waiting work stays waiting for the quiet time after a person's run ends, so a long
// background run doesn't start between two of theirs.
func TestDreamWaitsOutTheQuietAfterOwnWork(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		dir := t.TempDir()
		db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
		if err != nil {
			t.Fatal(err)
		}
		hub := events.New()
		files, err := media.New(filepath.Join(dir, "studio"), db, hub)
		if err != nil {
			t.Fatal(err)
		}
		image := &gatedProvider{started: make(chan int64, 2), release: make(chan struct{})}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": image})
		q.SetQuiet(5 * time.Minute)
		defer func() {
			close(image.release)
			cancel()
			q.Wait()
			db.Close()
		}()
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		own, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "flux", Origin: provenance.OriginComposer, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		if got := <-image.started; got != own.ID {
			t.Fatalf("own job = %d, want %d", got, own.ID)
		}
		dream, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "flux", Origin: "dream", Request: []byte(`{"prompt":"a creek"}`)})
		if err != nil {
			t.Fatal(err)
		}
		image.release <- struct{}{}
		time.Sleep(4 * time.Minute)
		synctest.Wait()
		if q.Unattended(ctx) {
			t.Fatal("someone is still here within the quiet")
		}
		if got, _ := db.Jobs.Job(ctx, account.ID, dream.ID); got.Status != "queued" || len(image.started) != 0 {
			t.Fatalf("Dream's job should wait out the quiet: %+v", got)
		}
		// Someone writing in the composer or Chat is still here, with no job to show for it.
		q.Attend()
		time.Sleep(2 * time.Minute)
		synctest.Wait()
		if got, _ := db.Jobs.Job(ctx, account.ID, dream.ID); q.Unattended(ctx) || got.Status != "queued" || len(image.started) != 0 {
			t.Fatalf("Dream's job should wait while someone writes: %+v", got)
		}
		time.Sleep(4 * time.Minute)
		synctest.Wait()
		if !q.Unattended(ctx) {
			t.Fatal("nobody is here once the quiet has passed")
		}
		if got := <-image.started; got != dream.ID {
			t.Fatalf("Dream's job = %d, want %d once the quiet has passed", got, dream.ID)
		}
	})
}
