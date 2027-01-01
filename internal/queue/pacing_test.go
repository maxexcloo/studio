package queue_test

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// held sends each job, then runs it until the test finishes its model's run, reporting each start.
type held struct {
	started chan jobs.Job
	finish  map[string]chan struct{}
}

func (h held) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	// Recorded before the queue hears of the submit, so the next job's start can't overtake it.
	h.started <- job
	reporter.Submitted()
	select {
	case <-h.finish[job.Model]:
	case <-ctx.Done():
	}
	return errors.New("finished")
}

func (held) Cancel(context.Context, jobs.Job) error { return nil }

func TestRadianceRunsOneRequestPerModelOwnWorkFirst(t *testing.T) {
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
		provider := held{started: make(chan jobs.Job, 8), finish: map[string]chan struct{}{"shared": make(chan struct{}), "other": make(chan struct{})}}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
		t.Cleanup(func() {
			cancel()
			q.Wait()
			db.Close()
		})
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		admit := func(model, origin string) jobs.Job {
			job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: model, Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
			if err != nil {
				t.Fatal(err)
			}
			return job
		}
		next := func() jobs.Job {
			select {
			case job := <-provider.started:
				return job
			case <-time.After(10 * time.Second):
				t.Fatal("no job started")
				return jobs.Job{}
			}
		}
		idle := func() {
			select {
			case job := <-provider.started:
				t.Fatalf("job %d started while its model was busy", job.ID)
			case <-time.After(50 * time.Millisecond):
			}
		}
		first := admit("shared", "")
		if next().ID != first.ID {
			t.Fatal("the first job should start at once")
		}
		dream := admit("shared", "dream")
		own := admit("shared", "")
		other := admit("other", "dream")
		idle()
		provider.finish["shared"] <- struct{}{}
		if got := next(); got.ID != own.ID {
			t.Fatalf("job %d started next, want the own job %d ahead of Dream's", got.ID, own.ID)
		}
		// Dream's work waits while own work runs, on any model, as the models share the GPUs.
		idle()
		provider.finish["shared"] <- struct{}{}
		started := []int64{next().ID, next().ID}
		if !slices.Contains(started, dream.ID) || !slices.Contains(started, other.ID) {
			t.Fatalf("jobs %v started, want Dream's %d and %d once own work finished", started, dream.ID, other.ID)
		}
		// New own work stops Dream's runs, which go back to wait with Dream's later work until it ends.
		waiting := admit("shared", "")
		later := admit("third", "dream")
		if got := next(); got.ID != waiting.ID {
			t.Fatalf("job %d started next, want the own job %d in place of Dream's", got.ID, waiting.ID)
		}
		idle()
		provider.finish["shared"] <- struct{}{}
		started = []int64{next().ID, next().ID, next().ID}
		for _, id := range []int64{dream.ID, other.ID, later.ID} {
			if !slices.Contains(started, id) {
				t.Fatalf("jobs %v started, want Dream's %d, %d and %d once own work finished", started, dream.ID, other.ID, later.ID)
			}
		}
	})
}

func TestWaitingVideoStartsAfterWaitingImages(t *testing.T) {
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
		provider := held{started: make(chan jobs.Job, 8), finish: map[string]chan struct{}{"image": make(chan struct{}), "video": make(chan struct{})}}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider, "video": provider})
		t.Cleanup(func() {
			cancel()
			q.Wait()
			db.Close()
		})
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		admit := func(kind, origin string) jobs.Job {
			job, err := q.Admit(ctx, account, jobs.Job{Kind: kind, Model: kind, Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
			if err != nil {
				t.Fatal(err)
			}
			return job
		}
		next := func() jobs.Job {
			select {
			case job := <-provider.started:
				return job
			case <-time.After(10 * time.Second):
				t.Fatal("no job started")
				return jobs.Job{}
			}
		}
		first := admit("image", "")
		if next().ID != first.ID {
			t.Fatal("the first job should start at once")
		}
		// The video is direct work on a free model, but Chat's image waits for its own model.
		image := admit("image", "chat")
		video := admit("video", "")
		select {
		case job := <-provider.started:
			t.Fatalf("job %d started while an image waited", job.ID)
		case <-time.After(50 * time.Millisecond):
		}
		provider.finish["image"] <- struct{}{}
		if got := next(); got.ID != image.ID {
			t.Fatalf("job %d started next, want the image %d ahead of the video %d", got.ID, image.ID, video.ID)
		}
		if got := next(); got.ID != video.ID {
			t.Fatalf("job %d started, want the video %d once no image waited", got.ID, video.ID)
		}
	})
}

// yielding runs images until the test finishes their model's run and follows videos until stopped,
// recording what Radiance is asked to cancel.
type yielding struct {
	held
	cancelled chan string
}

func (y yielding) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	if job.Kind != "video" {
		return y.held.Run(ctx, job, reporter)
	}
	if _, err := reporter.Submit(func(context.Context) (string, error) { return fmt.Sprint("video-", job.ID), nil }); err != nil {
		return err
	}
	y.started <- job
	<-ctx.Done()
	return ctx.Err()
}

func (y yielding) Cancel(_ context.Context, job jobs.Job) error {
	y.cancelled <- job.RadianceID
	return nil
}

// A person's work stops Dream's started video, which goes back to wait. Its run time starts anew
// with its next run, unless that goes on from parts this one made.
func TestOwnWorkStopsDreamsStartedVideo(t *testing.T) {
	t.Parallel()
	for name, parts := range map[string]bool{"whole": false, "in parts": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			stopDreamsVideo(t, parts)
		})
	}
}

func stopDreamsVideo(t *testing.T, parts bool) {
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
	provider := yielding{held{started: make(chan jobs.Job, 8), finish: map[string]chan struct{}{"own": make(chan struct{}), "dream-image": make(chan struct{})}},
		make(chan string, 8)}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider, "video": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	admit := func(kind, model, origin string) jobs.Job {
		job, err := q.Admit(ctx, account, jobs.Job{Kind: kind, Model: model, Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	next := func() jobs.Job {
		select {
		case job := <-provider.started:
			return job
		case <-time.After(10 * time.Second):
			t.Fatal("no job started")
			return jobs.Job{}
		}
	}
	video := admit("video", "dream-video", "dream")
	if next().ID != video.ID {
		t.Fatal("Dream's video should start on an idle queue")
	}
	if parts {
		if err := errors.Join(files.SavePartsPlan(video.ID, []byte("[]")), files.SavePart(video.ID, 0, "part", strings.NewReader("clip"))); err != nil {
			t.Fatal(err)
		}
	}
	image := admit("image", "dream-image", "dream")
	if next().ID != image.ID {
		t.Fatal("Dream's image should start beside its video")
	}
	own := admit("image", "own", "")
	if got := next(); got.ID != own.ID {
		t.Fatalf("job %d started, want the own job %d", got.ID, own.ID)
	}
	select {
	case id := <-provider.cancelled:
		if id != fmt.Sprint("video-", video.ID) {
			t.Fatalf("Radiance was asked to cancel %q, want Dream's video", id)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Dream's started video should stop for the person's work")
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		waiting, err := db.Jobs.Job(ctx, account.ID, video.ID)
		if err == nil && waiting.Status == "queued" && waiting.RadianceID == "" && waiting.Error == "" {
			if (waiting.StartedAt != 0) != parts {
				t.Fatalf("the stopped video started at %d", waiting.StartedAt)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("Dream's stopped video should wait again, unfailed: %+v %v", waiting, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestSlowRewriteLeavesTheModelToReadyWork(t *testing.T) {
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
		provider := held{started: make(chan jobs.Job, 8), finish: map[string]chan struct{}{"shared": make(chan struct{})}}
		q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
		t.Cleanup(func() {
			cancel()
			q.Wait()
			db.Close()
		})
		rewritten := make(chan struct{})
		q.SetExpand(func(ctx context.Context, _ accounts.Account, _ *jobs.Job, params map[string]json.RawMessage) error {
			if string(params["prompt"]) != `"a slow gum tree"` {
				return nil
			}
			select {
			case <-rewritten:
			case <-ctx.Done():
			}
			params["prompt"] = json.RawMessage(`"a rewritten gum tree"`)
			return nil
		})
		account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
		if err != nil {
			t.Fatal(err)
		}
		admit := func(prompt string) jobs.Job {
			job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "shared", Request: []byte(`{"prompt":"` + prompt + `"}`)})
			if err != nil {
				t.Fatal(err)
			}
			return job
		}
		next := func() jobs.Job {
			select {
			case job := <-provider.started:
				return job
			case <-time.After(10 * time.Second):
				t.Fatal("no job started")
				return jobs.Job{}
			}
		}
		slow := admit("a slow gum tree")
		ready := admit("a gum tree")
		if got := next(); got.ID != ready.ID {
			t.Fatalf("job %d started, want job %d while the first is still being rewritten", got.ID, ready.ID)
		}
		close(rewritten)
		select {
		case job := <-provider.started:
			t.Fatalf("job %d started while its model was busy", job.ID)
		case <-time.After(50 * time.Millisecond):
		}
		provider.finish["shared"] <- struct{}{}
		got := next()
		if got.ID != slow.ID || !strings.Contains(string(got.Request), "a rewritten gum tree") {
			t.Fatalf("job %d started with %s, want job %d rewritten", got.ID, got.Request, slow.ID)
		}
	})
}

// submitting is held that records each job's start with Radiance, as the Radiance providers do.
type submitting struct{ held }

func (s submitting) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	reporter.Submitted()
	return s.held.Run(ctx, job, reporter)
}

func TestAccountsTakeTurnsOnAModel(t *testing.T) {
	t.Parallel()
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
	provider := held{started: make(chan jobs.Job, 8), finish: map[string]chan struct{}{"shared": make(chan struct{})}}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": submitting{provider}})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	busy, err := db.Accounts.Account(ctx, "busy", "Busy")
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	admit := func(account accounts.Account) jobs.Job {
		job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "shared", Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	next := func() jobs.Job {
		select {
		case job := <-provider.started:
			return job
		case <-time.After(10 * time.Second):
			t.Fatal("no job started")
			return jobs.Job{}
		}
	}
	backlog := []jobs.Job{admit(busy), admit(busy), admit(busy)}
	if next().ID != backlog[0].ID {
		t.Fatal("the first job should start at once")
	}
	turn := admit(other)
	for _, want := range []int64{turn.ID, backlog[1].ID, backlog[2].ID} {
		provider.finish["shared"] <- struct{}{}
		if got := next(); got.ID != want {
			t.Fatalf("job %d started, want %d", got.ID, want)
		}
	}
}

// Each rewrite races the end of the run before it, which frees the model for an earlier job.
func TestRewrittenJobsStartInQueueOrder(t *testing.T) {
	t.Parallel()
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
	finish := make(chan struct{})
	provider := held{started: make(chan jobs.Job, 64), finish: map[string]chan struct{}{"shared": finish}}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	q.SetExpand(func(context.Context, accounts.Account, *jobs.Job, map[string]json.RawMessage) error {
		time.Sleep(time.Millisecond)
		return nil
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	close(finish)
	var group int64
	for range 12 {
		job, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "shared", GroupID: group, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		group = cmp.Or(group, job.ID)
	}
	var last int64
	for range 12 {
		select {
		case job := <-provider.started:
			if job.ID < last {
				t.Fatalf("job %d started after job %d", job.ID, last)
			}
			last = job.ID
		case <-time.After(10 * time.Second):
			t.Fatal("no job started")
		}
	}
}
