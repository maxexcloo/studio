package httpapi_test

import (
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestUpscaleRunsOnRadianceAndFollowsItsImage(t *testing.T) {
	fakeFFmpeg(t)
	// refusals answer the next upscale starts (POST) or polls (GET), before the fake sees them.
	type refusal struct {
		method, message string
		status          int
	}
	var mu sync.Mutex
	var refusals []refusal
	starts, polls := 0, 0
	// A fetched result Radiance is asked to discard before Studio saved its copy would be lost.
	var db *store.Store
	fetched, discarded, early := map[string]bool{}, 0, 0
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/v1/upscales/"), "/content"); ok && r.Method == "GET" {
			mu.Lock()
			fetched[id] = true
			mu.Unlock()
		}
		if id := strings.TrimPrefix(r.URL.Path, "/v1/upscales/"); r.Method == "DELETE" && fetched[id] {
			var saved bool
			if err := db.Read(r.Context(), func(tx *sql.Tx) error {
				return tx.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM jobs WHERE radiance_id=? AND status='done')", id).Scan(&saved)
			}); err != nil {
				t.Error(err)
			}
			mu.Lock()
			discarded++
			if !saved {
				early++
			}
			mu.Unlock()
		}
		start := r.Method == "POST" && r.URL.Path == "/v1/upscales"
		poll := r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/v1/upscales/") && !strings.HasSuffix(r.URL.Path, "/content")
		if start || poll {
			mu.Lock()
			if start {
				starts++
			} else {
				polls++
			}
			i := slices.IndexFunc(refusals, func(each refusal) bool { return each.method == r.Method })
			var refuse *refusal
			if i >= 0 {
				refuse = &refusals[i]
				refusals = slices.Delete(slices.Clone(refusals), i, i+1)
			}
			mu.Unlock()
			if refuse != nil {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(refuse.status)
				fmt.Fprintf(w, `{"error":{"message":%q}}`, refuse.message)
				return
			}
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	refuseNext := func(method string, status int, message string) {
		mu.Lock()
		refusals = append(refusals, refusal{method, message, status})
		mu.Unlock()
	}
	f := studio(t, t.TempDir(), upstream.URL)
	db = f.db
	events := stream(t, f, "")
	source := madeImage(t, f, events)

	options := readJSON[queue.UpscaleOptions](t, request(t, f, "GET", "/api/upscale", "", nil, 200))
	if fmt.Sprint(options) != "{[{fixture-imagesr [2048 4096]} {fixture-seedvr2 [2048]}]}" {
		t.Fatalf("upscale options: %v", options)
	}
	model := radiancefake.RestorationModel
	for _, invalid := range []struct{ body, field string }{
		{`{"kind":"upscale","model":"` + model + `","request":{}}`, "parentId"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.ImageModel, source), "model"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":1000}}`, model, source), "request.target"},
		// The 64×48 image reaches at most 256 px.
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":2048}}`, model, source), "request.target"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"quality":"fast"}}`, model, source), "request"},
		{`{"kind":"upscale","model":"` + model + `","parentId":999,"request":{}}`, "parentId"},
	} {
		got := readJSON[map[string]string](t, request(t, f, "POST", "/api/jobs", invalid.body, nil, 400))
		if got["field"] != invalid.field {
			t.Fatalf("%s: %v", invalid.body, got)
		}
	}
	// Radiance would answer a model without restoration 501; Studio refuses it before asking.
	mu.Lock()
	sent := starts
	mu.Unlock()
	if sent != 0 {
		t.Fatalf("Studio sent %d refused upscales to Radiance", sent)
	}

	upscale := func() store.Media {
		t.Helper()
		request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
		progress(t, events, "50")
		result, err := f.db.Media(t.Context(), 1, doneResult(t, events))
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	// The model is busy with another client's upscale at first, so Studio waits for it.
	refuseNext("POST", http.StatusTooManyRequests, "the restoration model is busy")
	first := upscale()
	mu.Lock()
	tries := starts
	mu.Unlock()
	if tries != 2 || !first.Hidden || first.Width != 128 || first.Height != 96 || first.MIME != "image/png" ||
		first.ParentID == nil || *first.ParentID != source || string(first.Params) != `{"upscale":{"engine":"fixture-imagesr","scale":2,"target":0}}` {
		t.Fatalf("upscaled copy after %d starts: %+v %s", tries, first, first.Params)
	}
	upscaled := func() store.Media {
		t.Helper()
		return readJSON[store.Media](t, request(t, f, "GET", fmt.Sprintf("/api/media/%d", source), "", nil, 200))
	}
	if item := upscaled(); item.UpscaleID == nil || *item.UpscaleID != first.ID {
		t.Fatalf("source: %+v", item)
	}
	second := upscale()
	if item := upscaled(); *item.UpscaleID != second.ID {
		t.Fatalf("a new upscale replaces the old: %+v %+v", item, second)
	}
	trashed := func(id int64) bool {
		t.Helper()
		m, err := f.db.Media(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		return m.DeletedAt != nil
	}
	if !trashed(first.ID) || trashed(second.ID) {
		t.Fatal("the replaced upscale went to the trash")
	}
	request(t, f, "DELETE", fmt.Sprintf("/api/media/%d", source), "", nil, 204).Body.Close()
	if !trashed(second.ID) {
		t.Fatal("the upscale follows its image to the trash")
	}
	request(t, f, "POST", fmt.Sprintf("/api/media/%d/restore", source), "", nil, 200).Body.Close()
	if trashed(second.ID) {
		t.Fatal("the upscale follows its image out of the trash")
	}

	// A refusal other than 429 is final: the job fails at once, without asking Radiance again.
	for _, refused := range []struct {
		refusal
		starts, polls int
	}{
		{refusal{"POST", "the target must keep the source's aspect ratio", http.StatusBadRequest}, 1, 0},
		{refusal{"GET", "this model cannot restore images", http.StatusNotImplemented}, 1, 1},
	} {
		mu.Lock()
		starts, polls = 0, 0
		mu.Unlock()
		refuseNext(refused.method, refused.status, refused.message)
		request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
		failed := string(eventOf(t, events, "job.failed").data)
		mu.Lock()
		asked := [2]int{starts, polls}
		mu.Unlock()
		if want := fmt.Sprintf("Upscale failed: Radiance returned HTTP %d: %s", refused.status, refused.message); !strings.Contains(failed, want) || asked != [2]int{refused.starts, refused.polls} {
			t.Fatalf("after %v starts and polls: %s", asked, failed)
		}
	}

	// A job queued for a model that no longer restores images, as across a release, fails when it
	// runs rather than asking Radiance.
	request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
	exec(t, f, "UPDATE jobs SET model = ? WHERE kind = 'upscale' AND status = 'queued'", radiancefake.ImageModel)
	mu.Lock()
	starts = 0
	mu.Unlock()
	request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	failed := string(eventOf(t, events, "job.failed").data)
	mu.Lock()
	sent = starts
	mu.Unlock()
	if !strings.Contains(failed, "choose a model that upscales") || sent != 0 {
		t.Fatalf("a stale upscale reached Radiance %d times: %s", sent, failed)
	}
	mu.Lock()
	defer mu.Unlock()
	if discarded == 0 || early != 0 {
		t.Fatalf("Radiance discarded %d finished upscales, %d before Studio saved them", discarded, early)
	}
}

func TestUpscaleIsOffWhileNoModelUpscales(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[{"id":%q,"state":"resident","capabilities":{"image_generation":true}}]}`, radiancefake.ImageModel)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	if options := readJSON[queue.UpscaleOptions](t, request(t, f, "GET", "/api/upscale", "", nil, 200)); len(options.Engines) != 0 {
		t.Fatalf("upscale options: %v", options)
	}
}
