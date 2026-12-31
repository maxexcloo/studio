package queue_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

type recorder struct {
	mu     sync.Mutex
	models []string
}

func (r *recorder) Run(_ context.Context, job jobs.Job, reporter *queue.Reporter) error {
	_, err := reporter.Submit(func(context.Context) (string, error) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.models = append(r.models, job.Model)
		return "", errors.New("recorded")
	})
	return err
}

func (*recorder) Cancel(context.Context, jobs.Job) error { return nil }

func TestUnpauseSubmitsInQueueOrder(t *testing.T) {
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
	provider := &recorder{}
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
	if _, err := q.Pause(ctx, account.ID, true); err != nil {
		t.Fatal(err)
	}
	var last jobs.Job
	for _, model := range []string{"first", "second", "third", "fourth"} {
		last, err = q.Admit(ctx, account, jobs.Job{Kind: "image", Model: model, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := q.Move(ctx, account.ID, []int64{last.ID}, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Pause(ctx, account.ID, false); err != nil {
		t.Fatal(err)
	}
	q.Wait()
	provider.mu.Lock()
	defer provider.mu.Unlock()
	if want := []string{"fourth", "first", "second", "third"}; !slices.Equal(provider.models, want) {
		t.Fatalf("submitted %v, want %v", provider.models, want)
	}
}

func TestGroupsHoldAndRetryFailed(t *testing.T) {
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
	provider := &recorder{}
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
	other, err := db.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Pause(ctx, other.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := q.Hold(ctx, true); err != nil {
		t.Fatal(err)
	}
	batch := []jobs.Job{{Kind: "image", Model: "batch-a", Request: []byte(`{"prompt":"a gum tree"}`)}, {Kind: "image", Model: "batch-b", Request: []byte(`{"prompt":"a gum tree"}`)}}
	if err := q.AdmitBatch(ctx, account, batch, nil); err != nil {
		t.Fatal(err)
	}
	lone, err := q.Admit(ctx, account, jobs.Job{Kind: "image", Model: "lone", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if batch[0].GroupID != batch[0].ID || batch[1].GroupID != batch[0].ID || lone.GroupID != lone.ID {
		t.Fatalf("wrong groups: %+v %+v", batch, lone)
	}
	if _, err := q.PauseGroup(ctx, account.ID, batch[0].GroupID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := q.PauseGroup(ctx, other.ID, batch[0].GroupID, true); err == nil {
		t.Fatal("paused another account's group")
	}
	if err := q.Hold(ctx, false); err != nil {
		t.Fatal(err)
	}
	recorded := func(want ...string) {
		t.Helper()
		provider.mu.Lock()
		defer provider.mu.Unlock()
		if !slices.Equal(provider.models, want) {
			t.Fatalf("submitted %v, want %v", provider.models, want)
		}
	}
	recorded("lone")
	state, err := q.PauseGroup(ctx, account.ID, batch[0].GroupID, false)
	if err != nil || state.Held || len(state.HeldGroups) != 0 {
		t.Fatalf("group not released: %+v %v", state, err)
	}
	recorded("lone", "batch-a", "batch-b")
	if state, err := db.Jobs.QueueState(ctx, other.ID); err != nil || !state.Paused {
		t.Fatalf("releasing the hold unpaused an account: %+v %v", state, err)
	}
	q.Wait()

	outcomes, err := q.RetryFailed(ctx, account, batch[0].GroupID)
	if err != nil || len(outcomes) != 2 || outcomes[0].Job == nil || outcomes[0].Job.GroupID != batch[0].GroupID {
		t.Fatalf("group retry failed: %+v %v", outcomes, err)
	}
	q.Wait()
	failed, err := db.Jobs.ListJobs(ctx, account.ID, 0, 1<<62, 10, "failed")
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range failed {
		if job.ID == batch[0].ID || job.ID == batch[1].ID {
			t.Fatalf("retried job still listed as failed: %+v", job)
		}
	}
	if len(failed) != 3 {
		t.Fatalf("want the lone failure and two retries, got %+v", failed)
	}
}

func TestRetryClaimsOnceAndHoldsRelease(t *testing.T) {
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
	provider := &recorder{}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	first, err := db.Accounts.Account(ctx, "first", "First")
	if err != nil {
		t.Fatal(err)
	}
	second, err := db.Accounts.Account(ctx, "second", "Second")
	if err != nil {
		t.Fatal(err)
	}
	recorded := func(want ...string) {
		t.Helper()
		q.Wait()
		provider.mu.Lock()
		defer provider.mu.Unlock()
		if !slices.Equal(provider.models, want) {
			t.Fatalf("submitted %v, want %v", provider.models, want)
		}
	}

	// Lifting the administrator's hold starts every account's work in one queue order.
	if err := q.Hold(ctx, true); err != nil {
		t.Fatal(err)
	}
	a, err := q.Admit(ctx, first, jobs.Job{Kind: "image", Model: "a", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	b, err := q.Admit(ctx, second, jobs.Job{Kind: "image", Model: "b", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Move(ctx, second.ID, []int64{b.ID}, 0); err != nil {
		t.Fatal(err)
	}
	if err := q.Hold(ctx, false); err != nil {
		t.Fatal(err)
	}
	// A move reorders only its own account's line; accounts still take turns.
	recorded("a", "b")

	// Concurrent retries of one failed job admit one fresh attempt.
	var wg sync.WaitGroup
	var mu sync.Mutex
	retried := 0
	for range 4 {
		wg.Go(func() {
			if _, err := q.Retry(ctx, first, a.ID); err == nil {
				mu.Lock()
				retried++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if retried != 1 {
		t.Fatalf("%d retries were admitted, want 1", retried)
	}
	recorded("a", "b", "a")

	// A retry refused as the job already has one leaves its run's model held.
	hold := func(account int64, job jobs.Job) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.Exec("INSERT INTO queue_model_holds(account_id,group_id,model,error) VALUES (?,?,?,'refused')", account, job.GroupID, job.Model)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	hold(first.ID, a)
	if _, err := q.Retry(ctx, first, a.ID); err == nil {
		t.Fatal("a job was retried twice")
	}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT 1 FROM queue_model_holds WHERE account_id=? AND group_id=? AND model='a'", first.ID, a.GroupID).Scan(new(int))
	}); err != nil {
		t.Fatalf("a refused retry let its model go: %v", err)
	}

	// A retry the queue refuses returns the original to the failed list.
	refusing := queue.New(ctx, db, files, hub, map[string]queue.Provider{})
	if _, err := refusing.Retry(ctx, second, b.ID); err == nil {
		t.Fatal("a job without a provider was retried")
	}
	if failed, err := db.Jobs.ListJobs(ctx, second.ID, 0, 1<<62, 10, "failed"); err != nil || len(failed) != 1 || failed[0].ID != b.ID {
		t.Fatalf("refused retry archived the original: %+v %v", failed, err)
	}

	// Neither a pause left on a finished group nor its held model holds its retry.
	if _, err := q.PauseGroup(ctx, second.ID, b.GroupID, true); err != nil {
		t.Fatal(err)
	}
	hold(second.ID, b)
	_, _, stream, _, stop := hub.Subscribe(second.ID, "test", "")
	defer stop()
	again, err := q.Retry(ctx, second, b.ID)
	if err != nil {
		t.Fatal(err)
	}
	recorded("a", "b", "a", "b")
	// The retry names the job it runs again, so whoever asked for that job finds the retry.
	if again.RetryOf != b.ID {
		t.Fatalf("the retry runs job %d again, want %d", again.RetryOf, b.ID)
	}
	if latest, err := db.Jobs.LatestJob(ctx, second.ID, b.ID); err != nil || latest.ID != again.ID {
		t.Fatalf("job %d stands as job %d (%v), want its retry %d", b.ID, latest.ID, err, again.ID)
	}
	if both, err := db.Jobs.JobsByID(ctx, second.ID, []int64{b.ID}); err != nil || len(both) != 2 {
		t.Fatalf("asking for job %d found %d jobs (%v), want it and its retry", b.ID, len(both), err)
	}
	// Only the queue's counts tell the app the original left the failed list.
	for {
		select {
		case event := <-stream:
			if event.Type == "queue.state" {
				return
			}
		case <-time.After(5 * time.Second):
			t.Fatal("a retry published no queue state")
		}
	}
}

// A queued job whose provider plugin is no longer enabled fails on restart, saying so.
func TestResumeFailsWorkWhosePluginIsOff(t *testing.T) {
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
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": &recorder{}})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at)
			VALUES (?,'image','cloud','grok','{}','queued',0,0) RETURNING id`, account.ID).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	if err := q.Resume(); err != nil {
		t.Fatal(err)
	}
	job, err := db.Jobs.Job(ctx, account.ID, id)
	if err != nil || job.Status != "failed" || job.Error != "Studio no longer runs this kind of work" {
		t.Fatalf("job of a plugin that is off: %+v %v", job, err)
	}
}

func TestWaitingJobsLineUpImagesBeforeVideosThenByOrigin(t *testing.T) {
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
	provider := &recorder{}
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
	if _, err := q.Pause(ctx, account.ID, true); err != nil {
		t.Fatal(err)
	}
	for _, job := range []jobs.Job{
		{Kind: "video", Model: "dream-video", Origin: "dream"},
		{Kind: "image", Model: "dream-image", Origin: "dream"},
		{Kind: "image", Model: "chat-image", Origin: "chat"},
		{Kind: "video", Model: "own-video"},
		{Kind: "image", Model: "iterate-image", Origin: "composer", OriginRef: "trail"},
		{Kind: "image", Model: "own-image"},
	} {
		job.Request = []byte(`{"prompt":"a gum tree"}`)
		if _, err := q.Admit(ctx, account, job); err != nil {
			t.Fatal(err)
		}
	}
	waiting, err := db.Jobs.Waiting(ctx, account.ID)
	if err != nil {
		t.Fatal(err)
	}
	var models []string
	for _, job := range waiting {
		models = append(models, job.Model)
	}
	if want := []string{"own-image", "iterate-image", "chat-image", "own-video", "dream-image", "dream-video"}; !slices.Equal(models, want) {
		t.Fatalf("waiting %v, want %v", models, want)
	}
}

// Pausing Dream for every account keeps its waiting work, and new work of its, through a restart,
// while people's work and liked drafts' upgrades go on; resuming starts it and wakes Dream.
func TestHoldDreamKeepsOnlyDreamsWork(t *testing.T) {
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
	provider := &recorder{}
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
	other, err := db.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	woken := 0
	q.SetDreamResumed(func() { woken++ })
	_, _, stream, _, stop := hub.Subscribe(other.ID, "test", "")
	defer stop()
	if err := q.HoldDream(ctx, true); err != nil {
		t.Fatal(err)
	}
	// Every account hears of it, those with nothing waiting too.
	for told := false; !told; {
		select {
		case event := <-stream:
			told = event.Type == "queue.state"
		case <-time.After(5 * time.Second):
			t.Fatal("an idle account wasn't told Dream is paused")
		}
	}
	for _, job := range []jobs.Job{{Model: "dream", Origin: "dream"}, {Model: "own"}, {Model: "upgrade", Origin: provenance.UpgradeOrigin.Kind, OriginRef: provenance.UpgradeOrigin.Ref}} {
		job.Kind, job.Request = "image", []byte(`{"prompt":"a gum tree"}`)
		if _, err := q.Admit(ctx, account, job); err != nil {
			t.Fatal(err)
		}
	}
	recorded := func(want ...string) {
		t.Helper()
		q.Wait()
		provider.mu.Lock()
		defer provider.mu.Unlock()
		if got := slices.Sorted(slices.Values(provider.models)); !slices.Equal(got, want) {
			t.Fatalf("submitted %v, want %v", got, want)
		}
	}
	recorded("own", "upgrade")
	if state, err := db.Jobs.QueueState(ctx, account.ID); err != nil || !state.DreamHeld || state.Held || state.Paused || state.Queued != 1 {
		t.Fatalf("Dream's pause isn't told apart: %+v %v", state, err)
	}
	// A new queue over the same database, as after a restart, still holds it.
	if err := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider}).Resume(); err != nil {
		t.Fatal(err)
	}
	recorded("own", "upgrade")
	if woken != 0 {
		t.Fatal("Dream was woken while paused")
	}
	if err := q.HoldDream(ctx, false); err != nil {
		t.Fatal(err)
	}
	recorded("dream", "own", "upgrade")
	if state, err := db.Jobs.QueueState(ctx, account.ID); err != nil || state.DreamHeld || woken != 1 {
		t.Fatalf("Dream didn't resume: %+v, woken %d times, %v", state, woken, err)
	}
}
