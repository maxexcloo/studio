package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestUpscaleRunsOnRadianceAndFollowsItsImage(t *testing.T) {
	fakeFFmpeg(t)
	// refusals answers the next upscales Studio starts, before the fake sees them.
	var mu sync.Mutex
	var refusals []func(http.ResponseWriter)
	starts := 0
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" && r.URL.Path == "/v1/upscales" {
			mu.Lock()
			starts++
			var refuse func(http.ResponseWriter)
			if len(refusals) > 0 {
				refuse, refusals = refusals[0], refusals[1:]
			}
			mu.Unlock()
			if refuse != nil {
				refuse(w)
				return
			}
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	refuseNext := func(status int, message string) {
		mu.Lock()
		refusals = append(refusals, func(w http.ResponseWriter) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			fmt.Fprintf(w, `{"error":{"message":%q}}`, message)
		})
		mu.Unlock()
	}
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	source := madeImage(t, f, events)

	options := readJSON[queue.UpscaleOptions](t, request(t, f, "GET", "/api/upscale", "", nil, 200))
	if fmt.Sprint(options) != "{[{fixture-imagesr [2048 4096]} {fixture-seedvr2 [2048]}]}" {
		t.Fatalf("upscale options: %v", options)
	}
	model := radiancefake.RestorationModel
	for _, refusal := range []struct{ body, field string }{
		{`{"kind":"upscale","model":"` + model + `","request":{}}`, "parentId"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.ImageModel, source), "model"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":1000}}`, model, source), "request.target"},
		// The 64×48 image reaches at most 256 px.
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":2048}}`, model, source), "request.target"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"quality":"fast"}}`, model, source), "request"},
		{`{"kind":"upscale","model":"` + model + `","parentId":999,"request":{}}`, "parentId"},
	} {
		got := readJSON[map[string]string](t, request(t, f, "POST", "/api/jobs", refusal.body, nil, 400))
		if got["field"] != refusal.field {
			t.Fatalf("%s: %v", refusal.body, got)
		}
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
	refuseNext(http.StatusTooManyRequests, "the restoration model is busy")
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

	refuseNext(http.StatusBadRequest, "the target must keep the source's aspect ratio")
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
	failed := string(eventOf(t, events, "job.failed").data)
	if !strings.Contains(failed, "Upscale failed: Radiance returned HTTP 400: the target must keep the source's aspect ratio") {
		t.Fatalf("failure: %s", failed)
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
