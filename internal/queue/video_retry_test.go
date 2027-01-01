package queue_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// videoFleet is a Radiance of three video models that records each request it is sent. "first" and
// "sibling" share a family; "another" sorts before "sibling".
type videoFleet struct {
	// catalogue, when set, is what /v1/models answers instead.
	catalogue string
	mu        sync.Mutex
	sent      []map[string]json.RawMessage
	// refuse answers a model's request with a status and error, and fail ends its video with one.
	refuse func(model string) (int, string)
	fail   func(model string) string
	// download, when set, serves a finished video's nth download itself when it returns true.
	download  func(w http.ResponseWriter, n int) bool
	downloads int
	deletes   int
}

func (v *videoFleet) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	v.mu.Lock()
	defer v.mu.Unlock()
	switch path := r.URL.Path; {
	case path == "/v1/models" && v.catalogue != "":
		_, _ = io.WriteString(w, v.catalogue)
	case path == "/v1/models":
		_, _ = io.WriteString(w, `{"data":[
			{"id":"first","metadata":{"display_name":"First","family_name":"gum"},"capabilities":{"video_generation":true}},
			{"id":"another","metadata":{"display_name":"Another","family_name":"wattle"},"capabilities":{"video_generation":true}},
			{"id":"sibling","metadata":{"display_name":"Sibling","family_name":"gum"},"capabilities":{"video_generation":true}}]}`)
	case path == "/admin/fleet":
		_, _ = io.WriteString(w, `{"models":[]}`)
	case path == "/v1/videos":
		var request map[string]json.RawMessage
		if prompt := r.FormValue("prompt"); prompt != "" {
			// A request with pictures is a form.
			request = map[string]json.RawMessage{}
			for _, name := range []string{"model", "prompt"} {
				request[name], _ = json.Marshal(r.FormValue(name))
			}
		} else {
			_ = json.NewDecoder(r.Body).Decode(&request)
		}
		v.sent = append(v.sent, request)
		if v.refuse != nil {
			if status, body := v.refuse(text(request["model"])); status != 0 {
				w.WriteHeader(status)
				_, _ = io.WriteString(w, body)
				return
			}
		}
		_, _ = fmt.Fprintf(w, `{"id":"video-%s","status":"queued"}`, text(request["model"]))
	case r.Method == http.MethodDelete:
		v.deletes++
		_, _ = io.WriteString(w, `{}`)
	case strings.HasSuffix(path, "/content"):
		v.downloads++
		if v.download != nil && v.download(w, v.downloads) {
			return
		}
		http.ServeFile(w, r, "../radiancefake/testdata/video.mp4")
	case r.Method == http.MethodGet && strings.HasPrefix(path, "/v1/videos/video-"):
		if v.fail != nil {
			if body := v.fail(strings.TrimPrefix(path, "/v1/videos/video-")); body != "" {
				_, _ = fmt.Fprintf(w, `{"id":"v","status":"failed","error":%s}`, body)
				return
			}
		}
		_, _ = io.WriteString(w, `{"id":"v","status":"completed","seconds":"2","size":"64x32"}`)
	default:
		_, _ = io.WriteString(w, `{}`)
	}
}

func text(raw json.RawMessage) string {
	var out string
	_ = json.Unmarshal(raw, &out)
	return out
}

func (v *videoFleet) models() []string {
	v.mu.Lock()
	defer v.mu.Unlock()
	var out []string
	for _, request := range v.sent {
		out = append(out, text(request["model"]))
	}
	return out
}

func newVideoQueue(t *testing.T, fleet *videoFleet) (*queue.Queue, accounts.Account) {
	t.Helper()
	client := radiance.New("http://radiance", "").Via(httptest.NewTestServer(t, fleet).Client().Transport)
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
	q := queue.New(ctx, db, files, hub, provider.Radiance(db, files, client, time.Millisecond))
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	a, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	// An administrator may use LoRAs.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET role='administrator' WHERE id=?", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if a, err = db.Accounts.EnabledAccount(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	return q, a
}

// last waits for the account's jobs to settle after admitted, with no retry due, and returns the
// newest and how many results they made between them.
func last(t *testing.T, q *queue.Queue, a accounts.Account, admitted jobs.Job) (jobs.Job, int) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		var newest jobs.Job
		results, settled := 0, true
		for id := admitted.ID; ; id++ {
			job, err := q.Store().Jobs.Job(t.Context(), a.ID, id)
			if err != nil {
				break
			}
			newest, results = job, results+len(job.Results)
			settled = (job.Status == "failed" || job.Status == "done") && job.RetryAt == 0
		}
		if settled {
			// A failure is saved before its retry is scheduled.
			time.Sleep(time.Second)
			if again, err := q.Store().Jobs.Job(t.Context(), a.ID, newest.ID); err == nil && again.RetryAt == 0 {
				if _, err := q.Store().Jobs.Job(t.Context(), a.ID, newest.ID+1); err != nil {
					return newest, results
				}
			}
		}
	}
	t.Fatal("the job never settled")
	return jobs.Job{}, 0
}

func TestAFailedVideoRecoversByItsCause(t *testing.T) {
	t.Parallel()
	only := func(broken, body string) func(string) string {
		return func(model string) string {
			if broken == "" || model == broken {
				return body
			}
			return ""
		}
	}
	refuses := func(status int, body string) func(string) (int, string) {
		return func(model string) (int, string) {
			if model == "first" {
				return status, body
			}
			return 0, ""
		}
	}
	const broke = `{"code":"generation_failed","message":"cannot read /srv/models/a.bin"}`
	for name, test := range map[string]struct {
		fleet   *videoFleet
		ran     []string
		error   string
		results int
	}{
		"an invalid request stops": {&videoFleet{fail: only("", `{"code":"invalid_request","message":"the clip is too short"}`)},
			[]string{"first"}, "The generator refused this run — check its settings", 0},
		"a refused request stops": {&videoFleet{refuse: refuses(400, `{"error":{"message":"size: not a size this model makes"}}`)},
			[]string{"first"}, "This model doesn't make that size — try another size", 0},
		"a failed run retries, then switches": {&videoFleet{fail: only("first", broke)},
			[]string{"first", "first", "sibling"}, "", 1},
		"every model failing ends": {&videoFleet{fail: only("", broke)},
			[]string{"first", "first", "sibling", "sibling"}, "The generator returned an error — try again or switch models", 0},
		"a model that can't load is left at once": {&videoFleet{refuse: refuses(500, `{"error":{"message":"no files","code":"weights_unavailable"}}`)},
			[]string{"first", "sibling"}, "", 1},
		"a model that doesn't make this is left at once": {&videoFleet{refuse: refuses(501, `{"error":{"message":"not implemented"}}`)},
			[]string{"first", "sibling"}, "", 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				q, a := newVideoQueue(t, test.fleet)
				q.AutoRetry(10*time.Millisecond, 1)
				job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", Request: []byte(
					`{"prompt":"a gum tree","seed":7,"seconds":2,"loras":["bark:0.8"],"negative_prompt":"blur","guidance_scale":4,"size":"1280x720"}`)})
				if err != nil {
					t.Fatal(err)
				}
				end, results := last(t, q, a, job)
				if got := test.fleet.models(); !slices.Equal(got, test.ran) || results != test.results || end.Error != test.error {
					t.Fatalf("ran on %v with %d results and error %q, want %v, %d and %q", got, results, end.Error, test.ran, test.results, test.error)
				}
				if end.Model == "first" {
					return
				}
				if end.Fallback != "Switched from First after a failure" {
					t.Errorf("the switched job says %q", end.Fallback)
				}
				// What was asked goes with the job; what the new model wouldn't take stays behind.
				test.fleet.mu.Lock()
				defer test.fleet.mu.Unlock()
				sent := test.fleet.sent[len(test.fleet.sent)-1]
				delete(sent, "model")
				if got, _ := json.Marshal(sent); string(got) != `{"loras":["bark:0.8"],"prompt":"a gum tree","seconds":2,"seed":7,"target":{"aspect_ratio":"16:9","short_edge":720}}` {
					t.Errorf("the switched job sent %s", got)
				}
			})
		})
	}
}

// A finished video whose download drops is downloaded again, not made again; one Studio's own
// storage can't keep, though its folder works, is never made again and says so.
func TestAFinishedVideoIsDownloadedAgainOnlyWhenTheConnectionDrops(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		download  func(t *testing.T) func(http.ResponseWriter, int) bool
		downloads int
		results   int
		error     string
	}{
		"a dropped connection": {func(*testing.T) func(http.ResponseWriter, int) bool {
			return func(w http.ResponseWriter, n int) bool {
				if n > 1 {
					return false
				}
				w.Header().Set("Content-Length", "1000")
				_, _ = io.WriteString(w, "cut short")
				return true
			}
		}, 2, 1, ""},
		"a storage error": {func(t *testing.T) func(http.ResponseWriter, int) bool {
			dirs := filepath.Join(filepath.Dir(t.TempDir()), "*", "studio", ".staging-*")
			return func(http.ResponseWriter, int) bool {
				staging, _ := filepath.Glob(dirs)
				for _, dir := range staging {
					_ = os.RemoveAll(dir)
				}
				return false
			}
		}, 3, 0, "Studio could not save the finished result"},
		"a result that can't be saved": {func(*testing.T) func(http.ResponseWriter, int) bool {
			return func(w http.ResponseWriter, _ int) bool {
				_, _ = io.WriteString(w, "no thumbnail can be made of this")
				return true
			}
		}, 1, 0, "Studio could not save the finished result"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				fleet := &videoFleet{download: test.download(t)}
				q, a := newVideoQueue(t, fleet)
				q.AutoRetry(time.Millisecond, 1)
				q.SetSaveDelays(time.Millisecond, time.Millisecond)
				job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				end, results := last(t, q, a, job)
				fleet.mu.Lock()
				downloads := fleet.downloads
				fleet.mu.Unlock()
				if renders := len(fleet.models()); renders != 1 || downloads != test.downloads || results != test.results || end.Error != test.error {
					t.Fatalf("%d renders, %d downloads, %d results and error %q, want 1, %d, %d and %q",
						renders, downloads, results, end.Error, test.downloads, test.results, test.error)
				}
				if failures := q.Streak("first"); failures != 0 {
					t.Errorf("the model counts %d failures, none its own", failures)
				}
			})
		})
	}
}

// A model without the memory to load keeps its retries where no other model can take the job.
// Not parallel, as it shortens refusalDelay.
func TestAnUnloadedVideoOnlyItsModelTakesRetriesThere(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		delay := *queue.RefusalDelay
		*queue.RefusalDelay = time.Millisecond
		t.Cleanup(func() { *queue.RefusalDelay = delay })
		fleet := &videoFleet{refuse: func(string) (int, string) {
			return 503, `{"error":{"message":"no room","code":"insufficient_memory"}}`
		}}
		q, a := newVideoQueue(t, fleet)
		q.AutoRetry(10*time.Millisecond, 1)
		q.SetPrepare(func(_ context.Context, _ accounts.Account, job *jobs.Job, _ map[string]json.RawMessage) error {
			if job.Model != "first" {
				return failures.ErrInvalidJob
			}
			return nil
		})
		job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		want := slices.Repeat([]string{"first"}, 2*(queue.RefusalTries+1))
		if end, _ := last(t, q, a, job); !slices.Equal(fleet.models(), want) || end.Status != "failed" {
			t.Fatalf("ran on %v and ended %s", fleet.models(), end.Status)
		}
	})
}

// localVideo stands for a cloud provider that offers a job's request to a local model.
type localVideo struct{ queue.Provider }

func (localVideo) Fallback(_ context.Context, _ accounts.Account, job jobs.Job, _ string) (jobs.Job, bool) {
	job.Provider, job.Model = provenance.ProviderRadiance, "sibling"
	return job, true
}

func TestACloudVideoMovingToALocalModelKeepsItsSize(t *testing.T) {
	t.Parallel()
	q, a := newVideoQueue(t, &videoFleet{})
	q.EnsureFleet(t.Context())
	job := jobs.Job{Kind: "video", Provider: provenance.ProviderCloud, Model: "cloud", Request: []byte(`{"prompt":"a gum tree","size":"1360x768","negative_prompt":"blur"}`)}
	q.SetProvider(job.Route(), localVideo{})
	moved, ok := q.Closest(t.Context(), a, job, nil)
	if !ok || moved.Model != "sibling" || string(moved.Request) != `{"prompt":"a gum tree","size":"1360x768"}` {
		t.Fatalf("moved %v to %s as %s", ok, moved.Model, moved.Request)
	}
	if !slices.ContainsFunc(moved.History, func(s provenance.PromptStep) bool {
		return s.Step == provenance.StepSkipped && strings.HasPrefix(s.Detail, "Negative prompt left out") && s.Negative == ""
	}) {
		t.Errorf("nothing says its negative prompt was left out: %+v", moved.History)
	}
}
