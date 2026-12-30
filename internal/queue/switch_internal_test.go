package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// oneFails fails every run on "first" with its status, or 500, and keeps those on other models going
// until its queue stops. It records the model of each run and stops listing "first" once unlisted is
// set.
type oneFails struct {
	mu       *sync.Mutex
	runs     *[]string
	status   int
	unlisted *bool
}

func (f oneFails) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	_, err := reporter.Submit(func(context.Context) (string, error) {
		f.mu.Lock()
		defer f.mu.Unlock()
		*f.runs = append(*f.runs, job.Model)
		if job.Model == "first" {
			failure := &radiance.HTTPError{Status: cmp.Or(f.status, 500), Message: "the run failed"}
			if f.status == 503 {
				failure.Code = "insufficient_memory"
			}
			return "", failure
		}
		return "", nil
	})
	if err != nil {
		return err
	}
	<-ctx.Done()
	return ctx.Err()
}

func (oneFails) Cancel(context.Context, store.Job) error { return nil }

func (f oneFails) fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	card := func(id, name, family string) radiance.Model {
		m := radiance.Model{ID: id}
		m.Metadata.Name, m.Metadata.FamilyName, m.Capabilities.Image = name, family, true
		return m
	}
	// "another" sorts first, so only its family keeps it from being chosen. Only "first" edits.
	first := card("first", "First", "gum")
	first.Capabilities.ImageEdit = true
	cards := map[string]radiance.Model{"first": first, "another": card("another", "Another", "wattle"),
		"sibling": card("sibling", "Sibling", "gum")}
	f.mu.Lock()
	defer f.mu.Unlock()
	if *f.unlisted {
		delete(cards, "first")
	}
	return radiance.Fleet{}, cards, nil
}

// switchFixture is a queue over oneFails, whose runs it waits for.
type switchFixture struct {
	t        *testing.T
	q        *Queue
	account  store.Account
	mu       sync.Mutex
	runs     []string
	said     string
	unlisted bool
}

func newSwitchFixture(t *testing.T, status int) *switchFixture {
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
	f := &switchFixture{t: t}
	hub.Observe("job.queued", func(_ int64, v any) {
		f.mu.Lock()
		f.said = v.(store.Job).Fallback
		f.mu.Unlock()
	})
	f.q = New(ctx, db, files, hub, map[string]Provider{"image": oneFails{&f.mu, &f.runs, status, &f.unlisted}})
	t.Cleanup(func() {
		cancel()
		f.q.Wait()
		db.Close()
	})
	if f.account, err = db.Account(ctx, "fixture", "Fixture"); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *switchFixture) admit(origin string) store.Job {
	f.t.Helper()
	job, err := f.q.Admit(f.t.Context(), f.account, store.Job{Kind: "image", Model: "first", Origin: origin,
		Request: []byte(`{"prompt":"a gum tree","num_inference_steps":4}`)})
	if err != nil {
		f.t.Fatal(err)
	}
	return job
}

// ran waits for the runs to be on want's models and returns what the last queued job said.
func (f *switchFixture) ran(want ...string) string {
	f.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		f.mu.Lock()
		got, said := slices.Clone(f.runs), f.said
		f.mu.Unlock()
		if slices.Equal(got, want) {
			return said
		}
		if time.Now().After(deadline) || len(got) > len(want) {
			f.t.Fatalf("ran on %v, want %v", got, want)
		}
	}
}

func TestAJobWhoseRetriesAreSpentSwitchesToAModelOfItsFamily(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 0)
	f.q.AutoRetry(10*time.Millisecond, 1)
	f.admit("")
	said := f.ran("first", "first", "sibling")
	if said != "Switched from First after a failure" {
		t.Fatalf("the switched job says %q, want that it switched from First", said)
	}
	if HitCloudLimit(store.Job{Fallback: said}) || !HitCloudLimit(store.Job{Fallback: "Switched from Grok at the cloud limit"}) {
		t.Fatal("only a switch at the cloud limit counts as one")
	}
}

func TestAJobRadianceRefusesForItsModelSwitchesAtOnceForEveryOrigin(t *testing.T) {
	t.Parallel()
	for _, origin := range []string{"", "chat", "dream", "mcp"} {
		f := newSwitchFixture(t, 404)
		// A retry on the first model would wait out the hour.
		f.q.AutoRetry(time.Hour, 1)
		f.admit(origin)
		f.ran("first", "sibling")
	}
}

// A run ends for memory only once it has asked for its model's load again and again.
func TestAJobWhoseModelCouldNotLoadSwitchesAtOnce(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 503)
	// A retry on the first model would wait out the hour.
	f.q.AutoRetry(time.Hour, 1)
	f.admit("dream")
	f.ran("first", "sibling")
}

func TestRetryingAJobWhoseModelRadianceNoLongerListsSwitches(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 0)
	job := f.admit("chat")
	f.ran("first")
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		failed, err := f.q.db.JobRequest(t.Context(), f.account.ID, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		if failed.Status == "failed" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the job is %s, want failed", failed.Status)
		}
	}
	f.mu.Lock()
	f.unlisted = true
	f.mu.Unlock()
	f.q.readFleet(t.Context())
	if _, err := f.q.Retry(t.Context(), f.account, job.ID); err != nil {
		t.Fatal(err)
	}
	// Its family went with its card, so the first working model of its kind takes it.
	if said := f.ran("first", "another"); said != "Switched from First after a failure" {
		t.Fatalf("the retried job says %q, want that it switched from First", said)
	}
}

// Radiance lists a cold model without capabilities after it restarts, so every read of its cards
// takes those it last listed: the model stays a candidate to switch to, and one guided by default
// keeps its own negative prompt.
func TestAColdModelKeepsTheCapabilitiesLastListed(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 0)
	if err := f.q.db.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"cold": json.RawMessage(`{"image_generation":true,"image_negative_prompt":true}`)}); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data":[{"id":"cold"},{"id":"new"}]}`))
	}))
	defer server.Close()
	client := radiance.New(server.URL, "")
	client.Fits = f.q.db
	cards, err := fleet.Cards(t.Context(), client)
	if err != nil {
		t.Fatal(err)
	}
	if capability.ModelCapabilities(cards["cold"]).Kind != "image" || capability.ModelCapabilities(cards["new"]).Kind != "unknown" {
		t.Fatalf("cold reads %q and new %q", capability.ModelCapabilities(cards["cold"]).Kind, capability.ModelCapabilities(cards["new"]).Kind)
	}
	request := map[string]json.RawMessage{"guidance_scale": json.RawMessage("3")}
	if nameNegative(request, cards["cold"]); request["negative_prompt"] != nil {
		t.Fatalf("a cold model guided by default was sent negative_prompt %s", request["negative_prompt"])
	}
}

// An invalid request never runs again, whether Radiance or the cloud refused it.
func TestAnInvalidCloudRequestNeverRetries(t *testing.T) {
	t.Parallel()
	if !failures.Recurs(fmt.Errorf("cloud: %w", &remote.Error{Status: 422})) || failures.Recurs(&remote.Error{Status: 503}) {
		t.Fatal("a cloud 422 should be permanent and a 503 temporary")
	}
}

func TestAJobMovingToAnotherModelTakesASizeThatModelMakes(t *testing.T) {
	t.Parallel()
	video, image := radiance.Model{}, radiance.Model{}
	video.Capabilities.Video = true
	image.Capabilities.Image, image.Capabilities.ImageMaxPixels, image.Capabilities.ImageSizeMultiple = true, 1024*1024, 16
	for _, c := range []struct {
		card       radiance.Model
		give, want string
	}{
		{video, `{"size":"1920x1088"}`, `{"size":"1920x1088"}`},
		{video, `{"prompt":"a gum tree"}`, `{"prompt":"a gum tree"}`},
		{image, `{"size":"2048x2048"}`, `{"size":"1024x1024"}`},
		{image, `{"size":"768x512"}`, `{"size":"768x512"}`},
	} {
		var params map[string]json.RawMessage
		if err := json.Unmarshal([]byte(c.give), &params); err != nil {
			t.Fatal(err)
		}
		resize(c.card, params)
		if got, _ := json.Marshal(params); string(got) != c.want {
			t.Errorf("%s moved as %s, want %s", c.give, got, c.want)
		}
	}
}

// Switching a held run moves the jobs another model can make, and the rest wait on, still held.
func TestSwitchingAHeldRunKeepsTheJobsNoOtherModelCanMake(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 400)
	ctx, db := t.Context(), f.q.db
	for id, raw := range map[string]string{"first": `{"image_generation":true,"image_edit":true}`, "another": `{"image_generation":true}`, "sibling": `{"image_generation":true}`} {
		if err := db.SaveModelCapabilities(ctx, map[string]json.RawMessage{id: json.RawMessage(raw)}); err != nil {
			t.Fatal(err)
		}
	}
	picture := store.Media{AccountID: f.account.ID, Kind: "image", MIME: "image/png", Width: 64, Height: 64, Path: "p.png"}
	if _, err := db.IngestMedia(ctx, "fixture", &picture); err != nil {
		t.Fatal(err)
	}
	jobs := make([]store.Job, 12)
	for i := range jobs {
		jobs[i] = store.Job{Kind: "image", Model: "first", Request: []byte(`{"prompt":"a gum tree"}`)}
		if i >= 8 {
			jobs[i].References = []store.Reference{{ID: picture.ID, Role: "reference"}}
		}
	}
	// Admitting starts each job as it goes by, so one that fails meanwhile would let an edit from the
	// end take its place. Let go together, they start in order.
	if err := f.q.Hold(ctx, true); err != nil {
		t.Fatal(err)
	}
	if err := f.q.AdmitBatch(ctx, f.account, jobs, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.q.Hold(ctx, false); err != nil {
		t.Fatal(err)
	}
	group := jobs[0].GroupID
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		state, err := db.QueueState(ctx, f.account.ID)
		if err != nil || time.Now().After(deadline) {
			t.Fatalf("never held: %+v %v", state, err)
		}
		if len(state.HeldModels) == 1 && state.Running == 0 {
			break
		}
	}
	outcomes, err := f.q.RetryHeld(ctx, f.account, group, true)
	if err != nil || len(outcomes) != len(jobs) {
		t.Fatalf("switched %+v: %v", outcomes, err)
	}
	for i, outcome := range outcomes {
		if edits := slices.ContainsFunc(jobs[8:], func(j store.Job) bool { return j.ID == outcome.ID }); (outcome.Job == nil) != edits {
			t.Errorf("outcome %d: %+v, an edit %v", i, outcome, edits)
		}
	}
	for _, job := range jobs[8:] {
		if got, err := db.Job(ctx, f.account.ID, job.ID); err != nil || got.Status != "queued" {
			t.Errorf("edit %d is %s, want still queued: %v", job.ID, got.Status, err)
		}
	}
	state, err := db.QueueState(ctx, f.account.ID)
	if err != nil || len(state.HeldModels) != 1 || state.HeldModels[0].Model != "first" {
		t.Errorf("the edits are no longer held: %+v %v", state.HeldModels, err)
	}
	// Nothing more can move, and asking again changes nothing.
	if _, err := f.q.RetryHeld(ctx, f.account, group, true); !failures.Refusal(err) {
		t.Errorf("switched what no other model can make: %v", err)
	}
}
