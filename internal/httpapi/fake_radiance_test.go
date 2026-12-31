package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestStudioUsesFakeRadianceThroughNormalQueue(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	events := apitest.Stream(t, f, "")
	for _, fixture := range []struct{ kind, model, mime string }{
		{"image", radiancefake.ImageModel, "image/png"},
		{"video", radiancefake.VideoModel, "video/mp4"},
	} {
		body := fmt.Sprintf(`{"kind":%q,"model":%q,"request":{"prompt":"Recorded fixture","seed":42,"size":"64x48","sampler":"private-sampler"}}`, fixture.kind, fixture.model)
		job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202))
		assertSummary := func(data []byte) {
			t.Helper()
			var brief jobs.Job
			if err := json.Unmarshal(data, &brief); err != nil || brief.Prompt != "Recorded fixture" ||
				brief.RequestSummary == nil || brief.RequestSummary.Seed == nil || *brief.RequestSummary.Seed != "42" ||
				brief.RequestSummary.Size == nil || *brief.RequestSummary.Size != "64x48" ||
				strings.Contains(string(data), "private-sampler") {
				t.Fatalf("job summary: %s %v", data, err)
			}
		}
		assertSummary(apitest.EventOf(t, events, "job.queued").Data)
		if fixture.kind == "image" {
			apitest.EventOf(t, events, "job.partial")
		}
		assertSummary(apitest.EventOf(t, events, "job.progress").Data)
		done := apitest.EventOf(t, events, "job.done")
		assertSummary(done.Data)
		assertSummary(apitest.ReadJSON[json.RawMessage](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d", job.ID), "", nil, 200)))
		var result jobs.Job
		if err := json.Unmarshal(done.Data, &result); err != nil || result.ID != job.ID || len(result.Results) != 1 {
			t.Fatalf("job result: %s %v", done.Data, err)
		}
		response := apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", result.Results[0].ID), "", nil, 200)
		// A generated picture's file holds its prompt and settings as other tools read them.
		written, has := media.ReadAIMetadata(response.Body)
		response.Body.Close()
		if response.Header.Get("Content-Type") != fixture.mime {
			t.Fatalf("media type: %v", response.Header)
		}
		if has != (fixture.kind == "image") || has && (written.Prompt != "Recorded fixture" || written.Seed != "42" || written.Model == "") {
			t.Fatalf("%s metadata: %+v %v", fixture.kind, written, has)
		}
	}
	// Studio deletes Radiance's copy in the background once it has kept its own.
	eventually(t, "Radiance let go of the saved video", func() bool {
		listed, err := upstream.Client().Get(upstream.URL + "/v1/videos")
		if err != nil {
			t.Fatal(err)
		}
		defer listed.Body.Close()
		var videos struct{ Data []json.RawMessage }
		if err := json.NewDecoder(listed.Body).Decode(&videos); err != nil {
			t.Fatal(err)
		}
		return len(videos.Data) == 0
	})
}

func TestColdModelsShowTheirCardsAndFamily(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var cold atomic.Bool
	generated := make(chan string, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" && cold.Load() {
			io.WriteString(w, `{"object":"list","data":[{"id":"fixture-image","state":"cold","metadata":{"brand":"SDXL","family_name":"sdxl","lora_base_models":["SDXL"]},"capabilities":{"image_generation":true,"image_edit":true,"image_max_output_pixels":65536}},
				{"id":"library-video","state":"cold","metadata":{"brand":"LTX","family_name":"ltx"},"capabilities":{"video_generation":true,"video_keyframes":true,"video_max_ref_images":1}},
				{"id":"chat/library-video","state":"cold","parent":"library-video"},{"id":"fixture-cold","state":"cold"}]}`)
			return
		}
		if r.URL.Path == "/v1/images/generations" {
			var sent struct{ Model string }
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &sent)
			generated <- sent.Model
			r.Body = io.NopCloser(strings.NewReader(string(body)))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	kinds := func() string {
		t.Helper()
		models := apitest.ReadJSON[struct {
			Data []struct {
				ID, Family, FamilyName string
				Capabilities           struct {
					Kind       string
					References int
					Edit       bool
					LoRAs      bool
				}
			}
		}](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
		got := []string{}
		for _, m := range models.Data {
			got = append(got, strings.TrimSpace(fmt.Sprint(m.ID, " ", m.Capabilities.Kind, " ", m.Capabilities.References, " ", m.Capabilities.Edit, " ", m.Capabilities.LoRAs, " ", m.Family, " ", m.FamilyName)))
		}
		return strings.Join(got, ", ")
	}
	apitest.Request(t, f, "PUT", "/api/library/items/models/fixture-image", `{"name":"Fixture Image","data":{"kind":"image","family":"sdxl"}}`, nil, 201).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/models/library-video", `{"name":"Library Video","data":{"kind":"video"}}`, nil, 201).Body.Close()
	cold.Store(true)
	// A name that runs on a parent model isn't listed; a cold card Radiance has never listed
	// capabilities for is listed as unknown, and takes work, which Radiance loads it for.
	want := "fixture-image image 4 true true sdxl SDXL, library-video video 1 false false ltx LTX, fixture-cold unknown 0 false false"
	if got := kinds(); got != want {
		t.Fatalf("cold models: %s", got)
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-cold","request":{"prompt":"a gum tree","size":"512x512"}}`, nil, 202).Body.Close()
	if got := <-generated; got != radiancefake.ColdModel {
		t.Fatalf("an unknown model's job reached Radiance for %q", got)
	}
	job := `{"kind":"image","model":"fixture-image","request":{"prompt":"a gum tree","size":"512x512"}}`
	if body := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", job, nil, 400)); body["field"] != "request.size" {
		t.Fatalf("a cold card's limits did not shape its jobs: %v", body)
	}
	// Once Radiance has listed a model's capabilities, its cold card keeps them after a restart.
	cold.Store(false)
	kinds()
	cold.Store(true)
	if got := kinds(); !strings.Contains(got, "fixture-cold image") {
		t.Fatalf("a cold card forgot what Radiance listed: %s", got)
	}
}

// Radiance lists one shared folder for every model; each model lists only the adapters whose
// base its card takes.
func TestLoRAsFollowTheirModelsAdapterBases(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	for model, want := range map[string]string{radiancefake.ImageModel: radiancefake.Adapter, radiancefake.ColdModel: radiancefake.OtherAdapter} {
		loras := apitest.ReadJSON[struct{ Data []struct{ ID string } }](t,
			apitest.Request(t, f, "GET", "/api/library/loras?model="+model, "", nil, 200))
		if got := fmt.Sprint(loras.Data); got != "[{"+want+"}]" {
			t.Errorf("%s lists %s", model, got)
		}
	}
}

func TestLibraryListsWhenEachRecordWasSaved(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	apitest.Request(t, f, "PUT", "/api/library/items/models/"+radiancefake.ImageModel, `{"name":"Fixture Image","data":{"kind":"image"}}`, nil, 201).Body.Close()
	apitest.Exec(t, f, "UPDATE library_item_versions SET saved_at = 1700000000000 WHERE id = ?", radiancefake.ImageModel)
	items := apitest.ReadJSON[struct{ Items []struct{ SavedAt int64 } }](t, apitest.Request(t, f, "GET", "/api/library/items/models", "", nil, 200))
	if items.Items[0].SavedAt != 1700000000000 {
		t.Fatalf("saved times: %+v", items.Items)
	}
}
