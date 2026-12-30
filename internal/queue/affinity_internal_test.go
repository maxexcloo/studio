package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// residentHeld runs each job until the test finishes it, on a Radiance where only "warm" is resident.
type residentHeld struct {
	started chan store.Job
	finish  chan struct{}
	// loads, when set, has Radiance hold one model at a time, the last asked for, as two-card
	// models do, instead of only "warm".
	loads *loads
}

type loads struct {
	mu       sync.Mutex
	resident string
	parked   string
	models   []string
}

// load makes model the resident one, counting a load when it wasn't.
func (l *loads) load(model string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.resident != model {
		l.resident = model
		l.models = append(l.models, model)
	}
}

func (h residentHeld) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	if h.loads != nil {
		h.loads.load(job.Model)
	}
	// Recorded before the queue hears of the submit, so the next job's start can't overtake it.
	h.started <- job
	reporter.Submitted()
	select {
	case <-h.finish:
	case <-ctx.Done():
	}
	return errors.New("finished")
}

func (residentHeld) Cancel(context.Context, store.Job) error { return nil }

func (h residentHeld) fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	if h.loads == nil {
		return radiance.Fleet{Models: []radiance.FleetModel{{ID: "warm", State: "resident"}, {ID: "cold", State: "cold"}, {ID: "cool", State: "cold"}, {ID: "chill", State: "cold"}}}, nil, nil
	}
	h.loads.mu.Lock()
	defer h.loads.mu.Unlock()
	var fleet radiance.Fleet
	for _, id := range []string{"warm", "cold", "cool", "chill"} {
		state := "cold"
		switch id {
		case h.loads.resident:
			state = "resident"
		case h.loads.parked:
			state = "parked"
		}
		fleet.Models = append(fleet.Models, radiance.FleetModel{ID: id, State: state})
	}
	return fleet, nil, nil
}

type affinityFixture struct {
	t        testing.TB
	q        *Queue
	provider residentHeld
	account  store.Account
}

// setAffinityLimit sets affinityLimit for the test, under q.mu as the queue reads it.
func setAffinityLimit(t *testing.T, q *Queue, limit time.Duration) {
	q.mu.Lock()
	affinityLimit = limit
	q.mu.Unlock()
	t.Cleanup(func() {
		q.mu.Lock()
		affinityLimit = 5 * time.Minute
		q.mu.Unlock()
	})
}

func newAffinityFixture(t testing.TB) affinityFixture { return newLoadingFixture(t, nil) }

func newLoadingFixture(t testing.TB, l *loads) affinityFixture {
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
	provider := residentHeld{started: make(chan store.Job, 8), finish: make(chan struct{}), loads: l}
	q := New(ctx, db, files, hub, map[string]Provider{"image": provider, "video": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	q.readFleet(ctx)
	return affinityFixture{t, q, provider, account}
}

func (f affinityFixture) admit(model, origin string) store.Job {
	return f.admitKind("image", model, origin)
}

func (f affinityFixture) admitKind(kind, model, origin string) store.Job {
	job, err := f.q.Admit(f.t.Context(), f.account, store.Job{Kind: kind, Model: model, Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		f.t.Fatal(err)
	}
	return job
}

func (f affinityFixture) next() int64 {
	select {
	case job := <-f.provider.started:
		return job.ID
	case <-time.After(10 * time.Second):
		f.t.Fatal("no job started")
		return 0
	}
}

func (f affinityFixture) idle() {
	select {
	case job := <-f.provider.started:
		f.t.Fatalf("job %d started early", job.ID)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestResidentModelsGoFirstUntilALoadHasWaitedItsTurn(t *testing.T) {
	f := newAffinityFixture(t)
	if first := f.admit("warm", ""); f.next() != first.ID {
		t.Fatal("the first job should start at once")
	}
	// Another account's Chat work lines up behind this one's, so only its overdue load goes first.
	other := f
	var err error
	if other.account, err = f.q.db.Account(t.Context(), "other", "Other"); err != nil {
		t.Fatal(err)
	}
	cold := other.admit("cold", "chat")
	warm := f.admit("warm", "")
	f.idle()
	if job, _ := f.q.db.Job(t.Context(), other.account.ID, cold.ID); job.Waiting != "Waiting for Warm to finish" {
		t.Errorf("a deferred load shows %q", job.Waiting)
	}
	f.provider.finish <- struct{}{}
	if got := f.next(); got != warm.ID {
		t.Fatalf("job %d started, want the resident model's %d before the load", got, warm.ID)
	}
	f.idle()

	// Once the load has waited its turn the resident model starts nothing new: the load goes when
	// the model's run ends, and the model's later work waits until the load has run.
	setAffinityLimit(t, f.q, 10*time.Millisecond)
	time.Sleep(20 * time.Millisecond)
	later := f.admit("warm", "")
	f.idle()
	f.provider.finish <- struct{}{}
	if got := f.next(); got != cold.ID {
		t.Fatalf("job %d started, want the load %d that waited its turn", got, cold.ID)
	}
	f.idle()
	if job, _ := f.q.db.Job(t.Context(), f.account.ID, later.ID); job.Waiting != "Waiting for Cold to load" {
		t.Errorf("work behind an overdue load shows %q", job.Waiting)
	}
	f.provider.finish <- struct{}{}
	if got := f.next(); got != later.ID {
		t.Fatalf("job %d started, want the resident model's %d after the load", got, later.ID)
	}
	if job, _ := f.q.db.Job(t.Context(), other.account.ID, cold.ID); job.Waiting != "" {
		t.Errorf("a released load still shows %q", job.Waiting)
	}
}

func TestMultiModelBatchDrainsResidentModelBeforeColdModels(t *testing.T) {
	f := newAffinityFixture(t)
	batch := []store.Job{
		{Kind: "image", Model: "cold", Request: []byte(`{"prompt":"c1"}`)},
		{Kind: "image", Model: "warm", Request: []byte(`{"prompt":"w1"}`)},
		{Kind: "image", Model: "cold", Request: []byte(`{"prompt":"c2"}`)},
		{Kind: "image", Model: "warm", Request: []byte(`{"prompt":"w2"}`)},
	}
	if err := f.q.AdmitBatch(t.Context(), f.account, batch, nil); err != nil {
		t.Fatal(err)
	}
	// All warm jobs finish back-to-back before cold starts, then all cold jobs run together.
	if got := f.next(); got != batch[1].ID {
		t.Fatalf("job %d started first, want resident model job %d", got, batch[1].ID)
	}
	f.idle()
	f.provider.finish <- struct{}{}
	if got := f.next(); got != batch[3].ID {
		t.Fatalf("job %d started second, want resident model job %d", got, batch[3].ID)
	}
	f.idle()
	f.provider.finish <- struct{}{}
	if got := f.next(); got != batch[0].ID {
		t.Fatalf("job %d started third, want cold model job %d", got, batch[0].ID)
	}
	f.idle()
	f.provider.finish <- struct{}{}
	if got := f.next(); got != batch[2].ID {
		t.Fatalf("job %d started fourth, want cold model job %d", got, batch[2].ID)
	}
}

// models finishes each run in turn, returning the models that started from the one running now on.
func (f affinityFixture) models(running string, more int) string {
	f.t.Helper()
	got := []string{running}
	for range more {
		f.provider.finish <- struct{}{}
		select {
		case job := <-f.provider.started:
			got = append(got, job.Model)
		case <-time.After(10 * time.Second):
			f.t.Fatalf("no job started after %v", got)
		}
	}
	return strings.Join(got, " ")
}

// line is the account's waiting models as Activity lists them.
func (f affinityFixture) line() string {
	f.t.Helper()
	waiting, err := f.q.db.Waiting(f.t.Context(), f.account.ID)
	if err != nil {
		f.t.Fatal(err)
	}
	models := make([]string, len(waiting))
	for i, job := range waiting {
		models[i] = job.Model
	}
	return strings.Join(models, " ")
}

// A Chat call queues each scene across its models as the scene is written: every model's jobs line
// up and run together, loading once, however long past affinityLimit the others wait.
func TestScenesAcrossModelsRunOneModelAtATime(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			f := newLoadingFixture(t, &loads{})
			setAffinityLimit(t, f.q, time.Millisecond)
			ctx := WithOrigin(t.Context(), store.Origin{Kind: "chat", Ref: "talk"}, "turn")
			for range 3 {
				var scene []store.Job
				for _, model := range []string{"warm", "cold", "cool"} {
					scene = append(scene, store.Job{Kind: kind, Model: model, Request: []byte(`{"prompt":"a gum tree"}`)})
				}
				if err := f.q.AdmitBatch(ctx, f.account, scene, nil); err != nil {
					t.Fatal(err)
				}
			}
			f.next()
			f.idle()
			time.Sleep(5 * time.Millisecond)
			if got := f.line(); got != "warm warm cold cold cold cool cool cool" {
				t.Errorf("the queue shows %s, want each model's jobs together", got)
			}
			if got := f.models("warm", 8); got != "warm warm warm cold cold cold cool cool cool" {
				t.Errorf("models ran in the order %s", got)
			}
			if got := f.provider.loads.models; len(got) != 3 {
				t.Errorf("models loaded in the order %v, want each once", got)
			}
		})
	}
}

// A run that ends during a pass, after a load was held for it, leaves later models to the next pass.
func TestALoadHeldForAnEndedRunKeepsItsPlace(t *testing.T) {
	f := newAffinityFixture(t)
	f.q.mu.Lock()
	defer f.q.mu.Unlock()
	job := func(id int64, model string) store.Job {
		return store.Job{ID: id, AccountID: f.account.ID, Kind: "image", Model: model, Status: "queued"}
	}
	f.q.active[-1] = &run{paced: true, own: true, model: "warm"}
	if h := f.q.waitsFor(job(1, "cold"), company{}, nil); h == nil || h.model != "warm" {
		t.Fatalf("the first load waits for %+v, want the run", h)
	}
	delete(f.q.active, -1)
	if h := f.q.waitsFor(job(2, "cool"), company{}, nil); h == nil || !h.soon {
		t.Fatalf("a later model's hold is %+v, want it left to the next pass", h)
	}
}

// So does one that ends after loaded work was held for its overdue load.
func TestWorkHeldForAnEndedOverdueLoadKeepsItsPlace(t *testing.T) {
	f := newAffinityFixture(t)
	f.q.mu.Lock()
	defer f.q.mu.Unlock()
	job := func(id int64, model string) store.Job {
		return store.Job{ID: id, AccountID: f.account.ID, Kind: "image", Model: model, Status: "queued"}
	}
	f.q.passed = map[string]bool{}
	f.q.active[-1] = &run{paced: true, own: true, model: "cold"}
	f.q.deferred[-1] = deferral{time.Now().Add(-affinityLimit), true, slot{account: f.account.ID}, "cold"}
	if h := f.q.waitsFor(job(1, "warm"), company{}, nil); h == nil || h.model != "cold" || !h.loads {
		t.Fatalf("the loaded model's job waits for %+v, want the overdue load", h)
	}
	delete(f.q.active, -1)
	delete(f.q.deferred, -1)
	if h := f.q.waitsFor(job(2, "cool"), company{}, nil); h == nil || !h.soon {
		t.Fatalf("a later model's hold is %+v, want it left to the next pass", h)
	}
}

// An account's loaded model gives way to another account's overdue load, never to its own, and
// takes up its work again after.
func TestOnlyAnotherAccountsOverdueLoadInterruptsABatch(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	setAffinityLimit(t, f.q, time.Millisecond)
	f.admit("warm", "")
	f.next()
	for _, model := range []string{"cold", "warm", "cold", "warm"} {
		f.admit(model, "")
	}
	other := f
	var err error
	if other.account, err = f.q.db.Account(t.Context(), "other", "Other"); err != nil {
		t.Fatal(err)
	}
	other.admit("cool", "chat")
	time.Sleep(5 * time.Millisecond)
	if got := f.models("warm", 5); got != "warm cool warm warm cold cold" {
		t.Fatalf("models ran in the order %s", got)
	}
}

func TestParkedModelsGoBeforeColdOnes(t *testing.T) {
	f := newLoadingFixture(t, &loads{parked: "chill"})
	f.admit("warm", "")
	f.next()
	for _, model := range []string{"cold", "chill", "warm", "cold", "chill"} {
		f.admit(model, "")
	}
	if got := f.models("warm", 5); got != "warm warm chill chill cold cold" {
		t.Fatalf("models ran in the order %s", got)
	}
}

func TestHeatRanksActiveResidentParkedCold(t *testing.T) {
	f := newLoadingFixture(t, &loads{resident: "warm", parked: "chill"})
	f.q.mu.Lock()
	f.q.active[-1] = &run{paced: true, model: "cool"}
	f.q.mu.Unlock()
	var jobs []store.Job
	for i, model := range []string{"cold", "chill", "warm", "cool", "cold", "chill", "warm", "cool"} {
		jobs = append(jobs, store.Job{ID: int64(i + 1), AccountID: f.account.ID, Kind: "image", Model: model})
	}
	var got []int64
	for _, job := range f.q.byAffinity(jobs) {
		got = append(got, job.ID)
	}
	f.q.mu.Lock()
	delete(f.q.active, -1)
	f.q.mu.Unlock()
	if want := []int64{4, 8, 3, 7, 2, 6, 1, 5}; !slices.Equal(got, want) {
		t.Fatalf("jobs ordered %v, want %v", got, want)
	}
}

// A job a person moved to the front runs next though it needs its model loaded, alone, and the
// loaded model's work follows it.
func TestAMovedJobRunsWhereItWasPut(t *testing.T) {
	f := newAffinityFixture(t)
	f.admit("warm", "")
	f.next()
	f.admit("warm", "")
	f.admit("warm", "")
	f.admit("cool", "")
	cold := f.admit("cold", "")
	if _, err := f.q.Move(t.Context(), f.account.ID, []int64{cold.ID}, 0); err != nil {
		t.Fatal(err)
	}
	f.provider.finish <- struct{}{}
	if got := f.next(); got != cold.ID {
		t.Fatalf("job %d started, want the moved job %d", got, cold.ID)
	}
	f.idle()
	if got := f.models("cold", 3); got != "cold warm warm cool" {
		t.Fatalf("models ran in the order %s", got)
	}
}

// A mixed-model Chat run whose loads are all overdue at once still runs each model's waiting jobs
// back to back, rather than one job a model with a load between each.
func TestOverdueLoadsDrainOneModelAtATime(t *testing.T) {
	f := newAffinityFixture(t)
	// Live queues rewrite each request ahead of its model, so waiting jobs start from release passes.
	f.q.SetExpand(func(context.Context, store.Account, *store.Job, map[string]json.RawMessage) error { return nil })
	f.admit("warm", "chat")
	f.next()
	for _, model := range []string{"cold", "cool", "cold", "cool", "cold", "cool"} {
		f.admit(model, "chat")
	}
	// Once every rewrite has landed, each model has a job waiting for its load. The rewrites land in
	// any order, so which jobs those are and which waited first vary: every one is made overdue,
	// cold's the longest.
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		f.q.mu.Lock()
		rewritten := 0
		for _, e := range f.q.expansions {
			select {
			case <-e.done:
				rewritten++
			default:
			}
		}
		models := map[string]bool{}
		for _, d := range f.q.deferred {
			models[d.model] = true
		}
		if rewritten == 6 && len(models) == 2 {
			for id, d := range f.q.deferred {
				d.since = time.Now().Add(-affinityLimit)
				if d.model == "cold" {
					d.since = d.since.Add(-time.Minute)
				}
				f.q.deferred[id] = d
			}
			f.q.mu.Unlock()
			break
		}
		f.q.mu.Unlock()
		if time.Now().After(deadline) {
			t.Fatal("the waiting loads were never deferred")
		}
	}
	var got []string
	for range 6 {
		f.provider.finish <- struct{}{}
		select {
		case job := <-f.provider.started:
			got = append(got, job.Model)
		case <-time.After(10 * time.Second):
			t.Fatalf("no job started after %v", got)
		}
	}
	if order := strings.Join(got, " "); order != "cold cold cold cool cool cool" {
		t.Fatalf("models ran in the order %s, want each drained before the next loads", order)
	}
}

// One person's loads on several models don't all go before another person's one: accounts take
// turns at overdue loads, each account's longest wait first.
func TestAccountsTakeTurnsAtOverdueLoads(t *testing.T) {
	f := newAffinityFixture(t)
	other, err := f.q.db.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	f.admit("warm", "")
	f.next()
	cold, cool := f.admit("cold", ""), f.admit("cool", "")
	chill, err := f.q.Admit(t.Context(), other, store.Job{Kind: "image", Model: "chill", Request: []byte(`{"prompt":"a gum tree"}`)})
	if err != nil {
		t.Fatal(err)
	}
	f.q.mu.Lock()
	for i, id := range []int64{cold.ID, cool.ID, chill.ID} {
		d, ok := f.q.deferred[id]
		if !ok {
			f.q.mu.Unlock()
			t.Fatalf("job %d's load was not deferred", id)
		}
		d.since = time.Now().Add(-affinityLimit - time.Duration(3-i)*time.Minute)
		f.q.deferred[id] = d
	}
	f.q.mu.Unlock()
	var got []int64
	for range 3 {
		f.provider.finish <- struct{}{}
		got = append(got, f.next())
	}
	if !slices.Equal(got, []int64{cold.ID, chill.ID, cool.ID}) {
		t.Fatalf("loads ran in the order %v, want the other account's %d between this one's %d and %d", got, chill.ID, cold.ID, cool.ID)
	}
}

// age makes a waiting job's deferred load overdue.
func (f affinityFixture) age(job store.Job) {
	f.t.Helper()
	f.q.mu.Lock()
	defer f.q.mu.Unlock()
	d, ok := f.q.deferred[job.ID]
	if !ok {
		f.t.Fatalf("job %d's load was not deferred", job.ID)
	}
	d.since = time.Now().Add(-affinityLimit)
	f.q.deferred[job.ID] = d
}

// as is the fixture on another account.
func (f affinityFixture) as(name string) affinityFixture {
	f.t.Helper()
	var err error
	if f.account, err = f.q.db.Account(f.t.Context(), name, name); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// runs finishes a run in flight before each of want and checks that they start in that order. One
// whose model is still resident may start beside the one before it.
func (f affinityFixture) runs(want ...store.Job) {
	f.t.Helper()
	for i, job := range want {
		f.provider.finish <- struct{}{}
		if got := f.next(); got != job.ID {
			f.t.Fatalf("job %d started, want %s %s, job %d, at %d", got, job.Model, job.Kind, job.ID, i)
		}
	}
}

// Waiting images run ahead of a video however overdue its load, one already sent but not taken
// included, and the video runs once none waits.
func TestWaitingImagesGoAheadOfAnOverdueVideo(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "")
	f.next()
	cold := f.admitKind("video", "cold", "")
	f.age(cold)
	first, second := f.admit("cool", ""), f.as("other").admit("chill", "chat")
	f.idle()
	f.runs(first, second, cold)
	yields := func() bool {
		return (&Reporter{queue: f.q, run: f.q.activeRun(cold.ID)}).Yield()
	}
	if yields() {
		t.Error("a video gave way with no image waiting")
	}
	image := f.admit("cool", "")
	if !yields() {
		t.Error("an overdue video Radiance hasn't taken should give way to a waiting image")
	}
	f.runs(image, cold)
}

// A video model that holds its turn keeps it from other videos, not from a waiting image.
func TestAVideoModelsTurnHoldsNoImageBack(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "")
	f.next()
	first := f.admitKind("video", "cold", "")
	f.age(first)
	f.runs(first)
	f.q.mu.Lock()
	held := f.q.hasTurn("cold")
	f.q.mu.Unlock()
	if !held {
		t.Fatal("the overdue video's model holds no turn")
	}
	other, second, image := f.admitKind("video", "chill", ""), f.admitKind("video", "cold", ""), f.admit("cool", "")
	f.idle()
	f.runs(image, second, other)
}

// Of two video models with no image waiting, another account's overdue one takes its turn.
func TestOverdueVideosTakeTurnsWithoutImages(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "")
	f.next()
	cold := f.as("other").admitKind("video", "cold", "chat")
	warm := f.admitKind("video", "warm", "")
	f.age(cold)
	f.runs(cold, warm)
}

// People's own overdue video still goes before Dream's image, and Dream's image before Dream's
// overdue video.
func TestOverdueVideosAndDreamsImages(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "")
	f.next()
	own := f.admitKind("video", "cold", "")
	f.age(own)
	image := f.admit("cool", "dream")
	f.runs(own, image)

	f = newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "dream")
	f.next()
	video := f.admitKind("video", "cold", "dream")
	f.age(video)
	image = f.admit("cool", "dream")
	f.runs(image, video)
}

// A video a person moved ahead of their image still runs first, overdue or not, after any image
// another account waits for.
func TestAMovedVideoGoesAheadOfItsAccountsImage(t *testing.T) {
	for name, c := range map[string]struct{ overdue, others bool }{
		"moved": {}, "overdue": {overdue: true}, "another account's image": {others: true}, "overdue with another account's image": {true, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newLoadingFixture(t, &loads{})
			f.admitKind("video", "warm", "")
			f.next()
			video := f.admitKind("video", "cold", "")
			image := f.admit("cool", "")
			if _, err := f.q.Move(t.Context(), f.account.ID, []int64{video.ID}, 0); err != nil {
				t.Fatal(err)
			}
			if c.overdue {
				f.age(video)
			}
			want := []store.Job{video, image}
			if c.others {
				want = []store.Job{f.as("other").admit("chill", ""), video, image}
			}
			f.idle()
			f.runs(want...)
		})
	}
}

// Two accounts that each moved an overdue video ahead of their own image have each video wait for
// the other's image, so neither video holds an image back and all run.
func TestMovedVideosOfTwoAccountsDoNotDeadlock(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "")
	f.next()
	other := f.as("other")
	// The videos arrive first, as one that waits for an image isn't deferred for its load.
	cold, chill := f.admitKind("video", "cold", ""), other.admitKind("video", "chill", "")
	f.age(cold)
	f.age(chill)
	f.admit("cool", "")
	other.admit("cool", "")
	for account, video := range map[int64]int64{f.account.ID: cold.ID, other.account.ID: chill.ID} {
		if _, err := f.q.Move(t.Context(), account, []int64{video}, 0); err != nil {
			t.Fatal(err)
		}
	}
	var images, videos int
	for range 4 {
		f.provider.finish <- struct{}{}
		select {
		case job := <-f.provider.started:
			if job.Kind == "image" {
				images++
			} else {
				videos++
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("the queue stopped after %d images and %d videos", images, videos)
		}
	}
	if images != 2 || videos != 2 {
		t.Fatalf("%d images and %d videos ran", images, videos)
	}
}

// A moved video that waits for another account's image on its own model doesn't hold that image's
// place in a pass.
func TestAVideoWaitsForAnImageOnItsOwnModel(t *testing.T) {
	f := newLoadingFixture(t, &loads{})
	f.admitKind("video", "warm", "")
	f.next()
	video := f.admitKind("video", "cold", "")
	f.admit("cool", "")
	if _, err := f.q.Move(t.Context(), f.account.ID, []int64{video.ID}, 0); err != nil {
		t.Fatal(err)
	}
	other := f.as("other").admit("cold", "chat")
	// Only the video and the other account's image are left to wait.
	jobs, err := f.q.db.Waiting(t.Context(), f.account.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.q.CancelEach(t.Context(), f.account.ID, []int64{jobs[1].ID}); err != nil {
		t.Fatal(err)
	}
	f.runs(other, video)
}

// Every waiting job says what it waits for now, those a release passes by or a pause holds too, so
// none names a model that has finished.
func TestWaitingJobsNeverNameAFinishedModel(t *testing.T) {
	f := newAffinityFixture(t)
	f.admit("warm", "")
	f.next()
	first, second := f.admit("cold", ""), f.admit("cold", "")
	paused := f.admit("cool", "")
	video := f.admitKind("video", "chill", "")
	dream := f.admit("warm", "dream")
	shows := func(when string, want map[int64]string) {
		t.Helper()
		for id, why := range want {
			var got string
			for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
				job, err := f.q.db.Job(t.Context(), f.account.ID, id)
				if err != nil {
					t.Fatal(err)
				}
				if got = job.Waiting; got == why {
					break
				}
			}
			if got != why {
				t.Errorf("%s, job %d shows %q, want %q", when, id, got, why)
			}
		}
	}
	const warm, cold = "Waiting for Warm to finish", "Waiting for Cold to finish"
	shows("while Warm runs", map[int64]string{first.ID: warm, second.ID: warm, paused.ID: warm, video.ID: WaitingForImages, dream.ID: warm})
	if _, err := f.q.PauseGroup(t.Context(), f.account.ID, paused.GroupID, true); err != nil {
		t.Fatal(err)
	}
	f.provider.finish <- struct{}{}
	if got := f.next(); got != first.ID {
		t.Fatalf("job %d started, want %d", got, first.ID)
	}
	shows("once Cold runs", map[int64]string{first.ID: "", second.ID: cold, paused.ID: "", video.ID: WaitingForImages, dream.ID: WaitingForWork})
}

func TestOwnWorkLoadsWithoutWaitingForDream(t *testing.T) {
	f := newAffinityFixture(t)
	if dream := f.admit("warm", "dream"); f.next() != dream.ID {
		t.Fatal("Dream's job should start at once")
	}
	own := f.admit("cold", "")
	if got := f.next(); got != own.ID {
		t.Fatalf("job %d started, want own work %d without waiting for Dream's model", got, own.ID)
	}
}

// A hold that keeps finding the model's load failed ends with that failure, which switches the
// job to another model; a hold that clears starts the count again.
func TestHoldEndsOnceTheLoadKeepsFailing(t *testing.T) {
	f := newAffinityFixture(t)
	job := f.admit("cold", "")
	r := &Reporter{queue: f.q, run: &run{model: job.Model, job: job}}
	const failure = "Not enough memory right now"
	for range LoadFailLimit - 1 {
		if err := r.holdFor(failure, failure); err != nil {
			t.Fatalf("hold = %v before the limit", err)
		}
		// Between tries Radiance shows the model waiting for room.
		if err := r.holdFor(WaitingForMemory, ""); err != nil {
			t.Fatal(err)
		}
	}
	err := r.holdFor(failure, failure)
	if held, ok := errors.AsType[HeldError](err); !ok || !held.Failed || err.Error() != failure || !unloaded(err) {
		t.Fatalf("hold = %v, want the load's failure", err)
	}
	if err := r.holdFor("", ""); err != nil {
		t.Fatal(err)
	}
	if err := r.holdFor(failure, failure); err != nil {
		t.Fatalf("a hold after a break = %v, want it counted afresh", err)
	}
}

func TestHoldFailsOnlyAfterAnUnbrokenHold(t *testing.T) {
	f := newAffinityFixture(t)
	job := f.admit("cold", "")
	active := &run{model: job.Model, job: job}
	r := &Reporter{queue: f.q, run: active}
	long := func() { r.heldSince = time.Now().Add(-HoldLimit - time.Minute) }
	if err := r.hold("Loading Cold"); err != nil || active.job.Waiting != "Loading Cold" {
		t.Fatalf("hold = %v, waiting %q", err, active.job.Waiting)
	}
	long()
	// Its error names what held it, without the progress last seen.
	if held, ok := errors.AsType[HeldError](r.hold("Loading Cold · 40% Read")); !ok || held.Why != "Loading Cold" {
		t.Fatalf("hold past the limit = %v, want HeldError for Loading Cold", held)
	}
	long()
	if err := r.hold(""); err != nil || active.job.Waiting != "" {
		t.Fatalf("clearing = %v, waiting %q", err, active.job.Waiting)
	}
	if err := r.hold("Loading Cold"); err != nil {
		t.Fatalf("a hold after a break = %v, want it counted afresh", err)
	}
	// Waiting for memory while another of Studio's requests runs isn't counted.
	f.q.mu.Lock()
	f.q.active[-1] = &run{paced: true, model: "warm", done: make(chan struct{})}
	f.q.mu.Unlock()
	long()
	if err := r.hold(WaitingForMemory); err != nil {
		t.Fatalf("waiting for memory behind another run = %v, want no failure", err)
	}
	f.q.mu.Lock()
	delete(f.q.active, -1)
	f.q.mu.Unlock()
}

// A loading model's wait says how far Radiance has got: its phase, or the share of weights read.
func TestLoadDetailFollowsRadiance(t *testing.T) {
	for _, c := range []struct {
		progress *radiance.LoadProgress
		want     string
	}{
		{nil, ""},
		{&radiance.LoadProgress{Phase: "preparing"}, " · Preparing"},
		{&radiance.LoadProgress{Phase: "reading", ReadBytes: 2, TotalBytes: 5}, " · 40% Read"},
		{&radiance.LoadProgress{Phase: "reading"}, ""},
		{&radiance.LoadProgress{Phase: "starting", ReadBytes: 5, TotalBytes: 5}, " · Starting"},
	} {
		if got := loadDetail(c.progress); got != c.want {
			t.Errorf("loadDetail(%+v) = %q, want %q", c.progress, got, c.want)
		}
	}
}

// A held request says what Radiance's fleet does with its model, in the words of Radiance 2.14: a
// model being restored has the state loading, and one waiting for room says for which.
func TestHoldReasonFollowsRadiancesFleet(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	for row, want := range map[string]string{
		`"state":"cold"`:                        "",
		`"state":"resident","doing":"yielding"`: "",
		`"state":"closing","doing":"leaving"`:   "",
		`"state":"loading","doing":"loading"`:   "Loading Krea 2",
		`"state":"loading","doing":"loading","load_seconds":12.4,"restore_seconds":2`:                                                 "Loading Krea 2 · Usually 12 s",
		`"state":"loading","doing":"loading","load_seconds":12.4,"load_progress":{"phase":"reading","read_bytes":2,"total_bytes":5}`:  "Loading Krea 2 · 40% Read",
		`"state":"loading","doing":"loading","load_seconds":12.4,"load_progress":{"phase":"starting","read_bytes":5,"total_bytes":5}`: "Loading Krea 2 · Starting",
		`"state":"loading","doing":"restoring","load_seconds":59.6}, {"id":"other","state":"resident"`:                                "Restoring Krea 2",
		`"state":"loading","doing":"restoring","load_seconds":90,"restore_seconds":0.3`:                                               "Restoring Krea 2 · Usually 1 s",
		`"state":"loading","doing":"restoring","restore_seconds":59.6`:                                                                "Restoring Krea 2 · Usually 1 min",
		`"state":"waiting","doing":"loading","waiting_for":"accelerator","load_progress":{"phase":"preparing"}`:                       WaitingForCard,
		`"state":"waiting","doing":"restoring","waiting_for":"host memory"`:                                                           WaitingForMemory,
	} {
		radianceStub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/admin/fleet" {
				fmt.Fprintf(w, `{"models":[{"id":"krea",%s}]}`, row)
				return
			}
			fmt.Fprint(w, `{"data":[{"id":"krea","metadata":{"display_name":"Krea 2"}}]}`)
		}))
		why, failure := HoldReason(radiance.New(radianceStub.URL, ""), f.q.db, "krea")(t.Context())
		radianceStub.Close()
		if why != want || failure != "" {
			t.Errorf("with %s, held for %q (%q), want %q", row, why, failure, want)
		}
	}
}

func TestAdmitRefusesAModelRadianceDoesNotList(t *testing.T) {
	f := newAffinityFixture(t)
	_, err := f.q.Admit(t.Context(), f.account, store.Job{Kind: "image", Model: "war", Request: []byte(`{"prompt":"a gum tree"}`)})
	if !errors.Is(err, ErrUnknownModel) {
		t.Fatalf("admit an unlisted model: %v", err)
	}
	f.admit("cold", "")
}

// A model paused after repeated failures can't start its waiting jobs, so a load one of them asked
// for before the pause holds no other model back.
func TestPausedModelsOverdueLoadHoldsNothingBack(t *testing.T) {
	f := newAffinityFixture(t)
	f.q.SetBreaker(Breaker{After: 2, For: time.Hour})
	f.admit("warm", "")
	f.next()
	cold := f.admit("cold", "")
	for range 2 {
		f.q.failed(cold, nil)
	}
	setAffinityLimit(t, f.q, time.Millisecond)
	time.Sleep(5 * time.Millisecond)
	f.provider.finish <- struct{}{}
	if job := f.admit("warm", ""); f.next() != job.ID {
		t.Fatal("another model's job didn't start")
	}
}
