package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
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

func (f oneFails) Run(ctx context.Context, job jobs.Job, reporter *Reporter) error {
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

func (oneFails) Cancel(context.Context, jobs.Job) error { return nil }

func (f oneFails) Fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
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
	account  accounts.Account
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
		f.said = v.(jobs.Job).Fallback
		f.mu.Unlock()
	})
	f.q = New(ctx, db, files, hub, map[string]Provider{"image": oneFails{&f.mu, &f.runs, status, &f.unlisted}})
	t.Cleanup(func() {
		cancel()
		f.q.Wait()
		db.Close()
	})
	if f.account, err = db.Accounts.Account(ctx, "fixture", "Fixture"); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *switchFixture) admit(origin string) jobs.Job {
	f.t.Helper()
	job, err := f.q.Admit(f.t.Context(), f.account, jobs.Job{Kind: "image", Model: "first", Origin: origin,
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
	if HitCloudLimit(jobs.Job{Fallback: said}) || !HitCloudLimit(jobs.Job{Fallback: "Switched from Grok at the cloud limit"}) {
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
		failed, err := f.q.db.Jobs.JobRequest(t.Context(), f.account.ID, job.ID)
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

// Switching a held run moves the jobs another model can make, and the rest wait on, still held.
func TestSwitchingAHeldRunKeepsTheJobsNoOtherModelCanMake(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 400)
	ctx, db := t.Context(), f.q.db
	for id, raw := range map[string]string{"first": `{"image_generation":true,"image_edit":true}`, "another": `{"image_generation":true}`, "sibling": `{"image_generation":true}`} {
		if err := db.Models.SaveModelCapabilities(ctx, map[string]json.RawMessage{id: json.RawMessage(raw)}); err != nil {
			t.Fatal(err)
		}
	}
	picture := items.Media{AccountID: f.account.ID, Kind: "image", MIME: "image/png", Width: 64, Height: 64, Path: "p.png"}
	if _, err := db.Items.IngestMedia(ctx, "fixture", &picture); err != nil {
		t.Fatal(err)
	}
	batch := make([]jobs.Job, 12)
	for i := range batch {
		batch[i] = jobs.Job{Kind: "image", Model: "first", Request: []byte(`{"prompt":"a gum tree"}`)}
		if i >= 8 {
			batch[i].References = []provenance.Reference{{ID: picture.ID, Role: "reference"}}
		}
	}
	// Admitting starts each job as it goes by, so one that fails meanwhile would let an edit from the
	// end take its place. Let go together, they start in order.
	if err := f.q.Hold(ctx, true); err != nil {
		t.Fatal(err)
	}
	if err := f.q.AdmitBatch(ctx, f.account, batch, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.q.Hold(ctx, false); err != nil {
		t.Fatal(err)
	}
	group := batch[0].GroupID
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		state, err := db.Jobs.QueueState(ctx, f.account.ID)
		if err != nil || time.Now().After(deadline) {
			t.Fatalf("never held: %+v %v", state, err)
		}
		if len(state.HeldModels) == 1 && state.Running == 0 {
			break
		}
	}
	outcomes, err := f.q.RetryHeld(ctx, f.account, group, true)
	if err != nil || len(outcomes) != len(batch) {
		t.Fatalf("switched %+v: %v", outcomes, err)
	}
	for i, outcome := range outcomes {
		if edits := slices.ContainsFunc(batch[8:], func(j jobs.Job) bool { return j.ID == outcome.ID }); (outcome.Job == nil) != edits {
			t.Errorf("outcome %d: %+v, an edit %v", i, outcome, edits)
		}
	}
	for _, job := range batch[8:] {
		if got, err := db.Jobs.Job(ctx, f.account.ID, job.ID); err != nil || got.Status != "queued" {
			t.Errorf("edit %d is %s, want still queued: %v", job.ID, got.Status, err)
		}
	}
	state, err := db.Jobs.QueueState(ctx, f.account.ID)
	if err != nil || len(state.HeldModels) != 1 || state.HeldModels[0].Model != "first" {
		t.Errorf("the edits are no longer held: %+v %v", state.HeldModels, err)
	}
	// Nothing more can move, and asking again changes nothing.
	if _, err := f.q.RetryHeld(ctx, f.account, group, true); !failures.Refusal(err) {
		t.Errorf("switched what no other model can make: %v", err)
	}
}

// A picture's finished prompt was written to its model's guide, so a move to another family adapts it,
// whatever queued it. A person's own words, and a move within the family, keep the prompt as it is.
func TestAFinishedPromptIsAdaptedToTheModelItMovesTo(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 0)
	const prompt = "a gum tree"
	moved := func(origin string, wrote provenance.PromptStepKind, enhance string, addOns []string, to string) string {
		t.Helper()
		job, ok := f.q.Closest(t.Context(), f.account, jobs.Job{Kind: "image", Model: "first", Origin: origin, Enhance: enhance, EnhanceAddOns: addOns,
			History: provenance.PromptHistory{{Step: wrote, Prompt: prompt}}, Request: []byte(`{"prompt":"` + prompt + `"}`)}, []string{to})
		if !ok || job.Model != to {
			t.Fatalf("a %q job moved to %q, want %q", origin, job.Model, to)
		}
		return job.Enhance
	}
	f.account.Access.Features = nil
	if got := moved("chat", provenance.StepChat, "", nil, "another"); got != "off" {
		t.Errorf("an account without the prompt assistant moved at %q", got)
	}
	f.account.Access.Features = map[string]bool{"promptAssistant": true}
	for _, c := range []struct {
		origin   string
		wrote    provenance.PromptStepKind
		enhance  string
		addOns   []string
		to, want string
	}{
		{"chat", provenance.StepChat, "", nil, "another", settings.EnhanceGuides},
		{"dream", provenance.StepDream, "", nil, "another", settings.EnhanceGuides},
		{"", provenance.StepWritten, "", nil, "another", settings.EnhanceGuides},
		{"chat", provenance.StepChat, "", nil, "sibling", "off"},
		{"chat", provenance.StepChat, "", []string{settings.AddOnNegative}, "another", "off"},
		{"chat", provenance.StepChat, "improve:tidy", nil, "another", "improve:tidy"},
		{"", provenance.StepTyped, "", nil, "another", "off"},
		{"compare", provenance.StepTyped, "", nil, "another", "off"},
		{"dream", provenance.StepEdited, "", nil, "another", "off"},
	} {
		if got := moved(c.origin, c.wrote, c.enhance, c.addOns, c.to); got != c.want {
			t.Errorf("a %q prompt queued from %q at %q moved to %q at %q, want %q", c.wrote, c.origin, c.enhance, c.to, got, c.want)
		}
	}
}

// fallsBack is a cloud provider whose jobs a local model can take.
type fallsBack struct{ oneFails }

func (fallsBack) Fallback(_ context.Context, _ accounts.Account, job jobs.Job, _ string) (jobs.Job, bool) {
	return jobs.Job{Kind: job.Kind, Provider: provenance.ProviderRadiance, Model: "sibling", Request: job.Request, Origin: job.Origin, AccountID: job.AccountID}, true
}

// A failed cloud job made again on a local model still leaves out what its request set aside.
func TestACloudJobMovedLocallyKeepsWhatItsRequestSetAside(t *testing.T) {
	t.Parallel()
	f := newSwitchFixture(t, 0)
	cloud := jobs.Job{Kind: "image", Provider: provenance.ProviderCloud, Model: "cloudy", Origin: "chat", AccountID: f.account.ID,
		SetAside: []string{"film grain"}, Request: []byte(`{"prompt":"a gum tree"}`)}
	f.q.providers[cloud.Route()] = fallsBack{oneFails{&f.mu, &f.runs, 0, &f.unlisted}}
	moved, ok := f.q.Closest(t.Context(), f.account, cloud, nil)
	if !ok || moved.Model != "sibling" || !slices.Equal(moved.SetAside, cloud.SetAside) {
		t.Errorf("moved %t to %q setting aside %q", ok, moved.Model, moved.SetAside)
	}
}
