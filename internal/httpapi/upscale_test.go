package httpapi_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestUpscaleRunsOnRadianceAndFollowsItsImage(t *testing.T) {
	t.Parallel()
	// refusal, when set, answers the next upscale before the fake sees it; hold keeps the next
	// one open until Studio closes it, then closes closed.
	var mu sync.Mutex
	var refusal *struct {
		message string
		status  int
	}
	var hold, closed chan struct{}
	starts := 0
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/edits" && strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
			mu.Lock()
			starts++
			refuse, held, done := refusal, hold, closed
			refusal, hold = nil, nil
			mu.Unlock()
			if held != nil {
				// The server notices the client leave only once it has read the body.
				_, _ = io.Copy(io.Discard, r.Body)
				close(held)
				<-r.Context().Done()
				close(done)
				return
			}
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
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	source := apitest.MadeImage(t, f, events)

	options := apitest.ReadJSON[jobrequest.UpscaleOptions](t, apitest.Request(t, f, "GET", "/api/upscale", "", nil, 200))
	if fmt.Sprint(options.Engines) != "[{fixture-imagesr Fixture ImageSR [1 2 4] [2048 4096] false 0 0 false} {fixture-seedvr2 Fixture SeedVR2 [1 2 4] [2048 4096] true 64 4 true}]" {
		t.Fatalf("upscale options: %v", options)
	}
	// The account's chosen upscaler comes first, so it is the default everywhere.
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"upscaleEngine":"fixture-seedvr2"}`, nil, 200)
	if options := apitest.ReadJSON[jobrequest.UpscaleOptions](t, apitest.Request(t, f, "GET", "/api/upscale", "", nil, 200)); options.Engines[0].ID != "fixture-seedvr2" {
		t.Fatalf("the chosen upscaler is not first: %v", options)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"upscaleEngine":null}`, nil, 200)
	model := radiancefake.RestorationModel
	for _, invalid := range []struct{ body, field string }{
		{`{"kind":"upscale","model":"` + model + `","request":{}}`, "parentId"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.ImageModel, source), "model"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":1000}}`, model, source), "request.target"},
		// The 64×48 image reaches at most 256 px.
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":2048}}`, model, source), "request.target"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"quality":"fast"}}`, model, source), "request"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"scale":3}}`, model, source), "request.scale"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":2048,"scale":2}}`, model, source), "request.scale"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"strength":0.5}}`, model, source), "request.strength"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"strength":1.5}}`, radiancefake.VideoRestorationModel, source), "request.strength"},
		{`{"kind":"upscale","model":"` + model + `","parentId":999,"request":{}}`, "parentId"},
	} {
		got := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", invalid.body, nil, 400))
		if got["field"] != invalid.field {
			t.Fatalf("%s: %v", invalid.body, got)
		}
	}
	// Radiance would answer a model that doesn't upscale 501; Studio refuses it before asking.
	mu.Lock()
	sent := starts
	mu.Unlock()
	if sent != 0 {
		t.Fatalf("Studio sent %d refused upscales to Radiance", sent)
	}

	upscale := func() items.Media {
		t.Helper()
		apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
		result, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	// A plain upscale doubles; 4x is the one other scale.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"scale":4}}`, model, source), nil, 202).Body.Close()
	fourfold, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
	if err != nil || fourfold.Width != 256 || fourfold.Height != 192 {
		t.Fatalf("4x copy: %+v %v", fourfold, err)
	}
	first := upscale()
	if !first.Hidden || first.Width != 128 || first.Height != 96 || first.MIME != "image/png" ||
		first.ParentID == nil || *first.ParentID != source {
		t.Fatalf("upscaled copy: %+v", first)
	}
	upscaled := func() items.Media {
		t.Helper()
		return apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", source), "", nil, 200))
	}
	if item := upscaled(); item.UpscaleID == nil || *item.UpscaleID != first.ID {
		t.Fatalf("source: %+v", item)
	}
	second := upscale()
	if item := upscaled(); *item.UpscaleID != second.ID {
		t.Fatalf("a new upscale is not the latest: %+v %+v", item, second)
	}
	// Every upscale stays, listed newest first with its upscaler's name.
	listed := apitest.ReadJSON[[]items.Upscale](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/upscales", source), "", nil, 200))
	var got []string
	for _, u := range listed {
		got = append(got, fmt.Sprintf("%d %s %dx%d", u.ID, u.ModelName, u.Width, u.Height))
	}
	if want := []string{
		fmt.Sprintf("%d Fixture ImageSR 128x96", second.ID),
		fmt.Sprintf("%d Fixture ImageSR 128x96", first.ID),
		fmt.Sprintf("%d Fixture ImageSR 256x192", fourfold.ID),
	}; !slices.Equal(got, want) {
		t.Fatalf("upscales = %v, want %v", got, want)
	}

	// A refusal fails the job in Studio's words, without asking again.
	mu.Lock()
	starts = 0
	refusal = &struct {
		message string
		status  int
	}{"the restoration exceeds the model's pixel limit", http.StatusBadRequest}
	mu.Unlock()
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
	failed := string(apitest.EventOf(t, events, "job.failed").Data)
	mu.Lock()
	sent = starts
	mu.Unlock()
	if !strings.Contains(failed, `"error":"The generator refused this run — check its settings"`) || sent != 1 {
		t.Fatalf("after %d starts: %s", sent, failed)
	}

	// Cancelling a running upscale closes its request to Radiance.
	mu.Lock()
	hold, closed = make(chan struct{}), make(chan struct{})
	held, done := hold, closed
	mu.Unlock()
	running := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202))
	<-held
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/jobs/", running.ID), "", nil, 202).Body.Close()
	apitest.EventOf(t, events, "job.cancelled")
	<-done

	// A job queued for a model that no longer restores images, as across a release, fails when it
	// runs rather than asking Radiance.
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, model, source), nil, 202).Body.Close()
	apitest.Exec(t, f, "UPDATE jobs SET model = ? WHERE kind = 'upscale' AND status = 'queued'", radiancefake.ImageModel)
	mu.Lock()
	starts = 0
	mu.Unlock()
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	failed = string(apitest.EventOf(t, events, "job.failed").Data)
	mu.Lock()
	sent = starts
	mu.Unlock()
	if !strings.Contains(failed, "choose a model that upscales") || sent != 0 {
		t.Fatalf("a stale upscale reached Radiance %d times: %s", sent, failed)
	}
}

func TestUpscaleDoublesAVideoOnAModelThatUpscalesVideos(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"video","model":"`+radiancefake.VideoModel+`","request":{"prompt":"a gum tree"}}`, nil, 202).Body.Close()
	clip := apitest.DoneResult(t, events)

	for _, invalid := range []struct{ body, field string }{
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.RestorationModel, clip), "model"},
		{fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{"target":2048}}`, radiancefake.VideoRestorationModel, clip), "request.target"},
	} {
		got := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", invalid.body, nil, 400))
		if got["field"] != invalid.field {
			t.Fatalf("%s: %v", invalid.body, got)
		}
	}
	// The fixture clip is 8 frames of 32x18, which doubles to fixture-seedvr2's 64 px a side, in
	// multiples of 4, and its 8 frames.
	refused := func(width, height int, seconds float64) {
		t.Helper()
		apitest.Exec(t, f, "UPDATE media SET width = ?, height = ?, duration = ? WHERE id = ?", width, height, seconds, clip)
		body := fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.VideoRestorationModel, clip)
		if got := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 400)); got["field"] != "parentId" {
			t.Fatalf("%dx%d: %v", width, height, got)
		}
	}
	refused(40, 18, 1)
	refused(18, 40, 1)
	refused(32, 17, 1)
	refused(32, 18, 2)
	apitest.Exec(t, f, "UPDATE media SET width = 32, height = 18, duration = 1 WHERE id = ?", clip)
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.VideoRestorationModel, clip), nil, 202).Body.Close()
	apitest.Progress(t, events, "25")
	copy, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
	if err != nil {
		t.Fatal(err)
	}
	if !copy.Hidden || copy.Kind != "video" || copy.Width != 64 || copy.Height != 36 || copy.ParentID == nil || *copy.ParentID != clip {
		t.Fatalf("upscaled copy: %+v", copy)
	}
	if item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", clip), "", nil, 200)); item.UpscaleID == nil || *item.UpscaleID != copy.ID {
		t.Fatalf("source: %+v", item)
	}
}

func TestUpscaleIsOffWhileNoModelUpscales(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[{"id":%q,"state":"resident","capabilities":{"image_generation":true}}]}`, radiancefake.ImageModel)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	if options := apitest.ReadJSON[jobrequest.UpscaleOptions](t, apitest.Request(t, f, "GET", "/api/upscale", "", nil, 200)); len(options.Engines) != 0 {
		t.Fatalf("upscale options: %v", options)
	}
}

func TestDreamUpscalesRunInTheBackground(t *testing.T) {
	var mu sync.Mutex
	var priorities []string
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/edits" {
			if err := r.ParseMultipartForm(64 << 20); err == nil {
				mu.Lock()
				priorities = append(priorities, r.FormValue("priority"))
				mu.Unlock()
			}
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	source := apitest.MadeImage(t, f, events)
	body := fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.RestorationModel, source)
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
	apitest.DoneResult(t, events)
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
	apitest.Exec(t, f, "UPDATE jobs SET origin = 'dream' WHERE kind = 'upscale' AND status = 'queued'")
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	apitest.DoneResult(t, events)
	mu.Lock()
	defer mu.Unlock()
	if fmt.Sprint(priorities) != "[ -1]" {
		t.Fatalf("priorities sent: %q", priorities)
	}
}

// A result Dream still holds upscales from its card, while another hidden item and an upscaled copy don't.
func TestUpscaleTakesAWaitingDreamResult(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	source := apitest.MadeImage(t, f, events)
	body := fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.RestorationModel, source)
	apitest.Exec(t, f, "UPDATE media SET hidden = 1 WHERE id = ?", source)
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 400).Body.Close()
	apitest.Exec(t, f, "UPDATE media SET origin = 'dream' WHERE id = ?", source)
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
	apitest.DoneResult(t, events)
	apitest.Exec(t, f, "UPDATE media SET action = 'upscale' WHERE id = ?", source)
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 400).Body.Close()
}

// An upscale's strength reaches Radiance for an image and a clip, is left out where none was
// chosen, and falls back to the account's own only where Studio chooses the upscale.
func TestUpscaleSendsItsStrength(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var sent []string
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.URL.Path == "/v1/images/edits" || r.URL.Path == "/v1/videos") && strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
			if err := r.ParseMultipartForm(64 << 20); err == nil {
				mu.Lock()
				sent = append(sent, r.URL.Path+" "+r.FormValue("model")+" "+strings.Join(r.MultipartForm.Value["strength"], ","))
				mu.Unlock()
			}
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	source := apitest.MadeImage(t, f, events)
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"video","model":"`+radiancefake.VideoModel+`","request":{"prompt":"a gum tree"}}`, nil, 202).Body.Close()
	clip := apitest.DoneResult(t, events)
	model := radiancefake.VideoRestorationModel
	run := func(parent int64, request string) {
		t.Helper()
		apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":%s}`, model, parent, request), nil, 202).Body.Close()
		apitest.DoneResult(t, events)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"upscaleStrength":2}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"upscaleStrength":0.8}`, nil, 200).Body.Close()
	run(source, `{"strength":0.65}`)
	run(source, `{"strength":0}`)
	run(source, `{}`)
	run(clip, `{"strength":0.65}`)
	listed := apitest.ReadJSON[[]items.Upscale](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/upscales", source), "", nil, 200))
	if len(listed) != 3 || listed[0].Strength != nil || listed[1].Strength == nil || *listed[1].Strength != 0 || listed[2].Strength == nil || *listed[2].Strength != .65 {
		t.Fatalf("listed strengths: %+v", listed)
	}

	// After a draft: the job's own strength, then the account's, and none on a model that takes none.
	after := func(extra string) {
		t.Helper()
		apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","upscaleAfter":true`+extra+`}}`, nil, 202).Body.Close()
		apitest.DoneResult(t, events)
		apitest.DoneResult(t, events)
	}
	after(`,"upscaleModel":"` + model + `","upscaleStrength":0.5`)
	after(`,"upscaleModel":"` + model + `"`)
	after(`,"upscaleModel":"` + radiancefake.RestorationModel + `","upscaleStrength":0.5`)
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","upscaleAfter":true,"upscaleStrength":2}}`, nil, 400).Body.Close()

	mu.Lock()
	defer mu.Unlock()
	image := "/v1/images/edits " + model + " "
	if want := []string{image + "0.65", image + "0", image, "/v1/videos " + model + " 0.65", image + "0.5", image + "0.8",
		"/v1/images/edits " + radiancefake.RestorationModel + " "}; !slices.Equal(sent, want) {
		t.Fatalf("sent %q, want %q", sent, want)
	}
}
