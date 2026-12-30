package httpapi_test

import (
	"database/sql"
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
	"github.com/maxexcloo/studio/internal/store/accounts"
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

func TestModelsCarryComposerCapabilities(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	models := apitest.ReadJSON[struct {
		Data []struct {
			ID           string
			Capabilities json.RawMessage
		}
	}](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
	got := map[string]string{}
	for _, model := range models.Data {
		got[model.ID] = string(model.Capabilities)
	}
	want := map[string]string{
		// An edit model whose card doesn't say its edits take a mask gets no mask editor, and
		// takes MaxReferences pictures where the card doesn't say how many; its card's adapter
		// bases offer LoRAs. Its defaults are what Radiance fills in, not the card's own 50 steps.
		radiancefake.ImageModel:       `{"kind":"image","speed":"quality","references":4,"edit":true,"defaultSize":"1024x1024","batch":16,"loras":true,"guidance":5,"defaultSteps":20,"stepRange":[10,30],"guidanceRange":[3,8],"loraRank":64}`,
		radiancefake.InpaintModel:     `{"kind":"image","speed":"quality","references":2,"edit":true,"inpaint":true,"strength":true,"feather":true,"maxPixels":65536,"sizeMultiple":16,"negative":true,"transparent":true}`,
		radiancefake.VideoModel:       `{"kind":"video","speed":"quality","references":1,"promptTokens":512,"samplers":["euler","res_multistep"],"schedulers":["normal","simple","beta","beta_57"],"audio":true,"defaultSize":"1344x768","length":{"minFrames":17,"maxFrames":161,"frameStep":4,"fps":16},"startFrame":true}`,
		radiancefake.FramesVideoModel: `{"kind":"video","speed":"quality","references":1,"promptTokens":512,"length":{"minFrames":9,"maxFrames":241,"frameStep":8,"fps":23.976023976023978},"startFrame":true,"endFrame":true,"videoReferences":2,"videoClips":1,"videoSounds":1,"song":true}`,
		radiancefake.ChatModel:        `{"kind":"chat","vision":true}`,
		// A pool lists once; its members are not offered.
		radiancefake.PoolModel:             `{"kind":"image","speed":"quality","references":8,"edit":true}`,
		radiancefake.EmbedModel:            `{"kind":"embedding"}`,
		radiancefake.ColdModel:             `{"kind":"image","speed":"fast","loras":true,"loraRank":16}`,
		radiancefake.RestorationModel:      `{"kind":"upscale"}`,
		radiancefake.VideoRestorationModel: `{"kind":"upscale"}`,
		radiancefake.MaskModel:             `{"kind":"mask"}`,
		radiancefake.FineMaskModel:         `{"kind":"mask"}`,
		radiancefake.MusicModel:            `{"kind":"audio","audioKind":"music","maxSeconds":360,"instructions":true,"instructionsRequired":true}`,
		radiancefake.SpeechModel:           `{"kind":"audio","audioKind":"speech","maxSeconds":41,"instructions":true,"voice":true,"builtInVoices":["Coral","Wren"],"voiceLibrary":true,"audioReferences":2}`,
		// A card from before audio_kind isn't offered for audio.
		radiancefake.PlainAudioModel: `{"kind":"other"}`,
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("capabilities: %v", got)
	}
	// 161 frames at 16 a second is 10.06 seconds; a longer clip is refused before Radiance sees it.
	job := func(seconds string, status int) *http.Response {
		t.Helper()
		return apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"surf","seconds":%s}}`, radiancefake.VideoModel, seconds), nil, status)
	}
	if body := apitest.ReadJSON[map[string]string](t, job(`10.1`, 400)); body["field"] != "request.seconds" {
		t.Fatalf("refusal: %v", body)
	}
	job(`10.0625`, 202).Body.Close()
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

func TestEstimateScalesRecentJobs(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	type estimate struct {
		Seconds *float64
		Samples int
	}
	path, body := "/api/estimate", `{"kind":"image","model":"fixture-image","request":{"prompt":"a gum tree","count":2,"steps":10}}`
	if got := apitest.ReadJSON[estimate](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Samples != 0 || got.Seconds != nil {
		t.Fatalf("estimate without history: %+v", got)
	}
	me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	// Queued from 0 to 1000 ms, then ran 4 s; the job without a start time has no run time.
	err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,started_at,updated_at)
			VALUES (?1,'image','fixture-image','{"num_inference_steps":20}','done',0,1000,5000),
			       (?1,'image','fixture-image','{"num_inference_steps":20}','done',0,NULL,90000)`, me.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := apitest.ReadJSON[estimate](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Samples != 1 || got.Seconds == nil || *got.Seconds != 2 {
		t.Fatalf("estimate should halve the steps of a 4 s run and keep two results in parallel: %+v", got)
	}
	// A waiting job is ahead of the next one, for as long as its model usually runs; Chat's waits
	// behind a direct run.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,origin,created_at,updated_at)
			VALUES (?1,'image','fixture-image','{"num_inference_steps":20}','queued','composer',0,0),
			       (?1,'image','fixture-image','{"num_inference_steps":20}','queued','chat',0,0)`, me.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := apitest.ReadJSON[struct{ Wait float64 }](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Wait != 4 {
		t.Fatalf("estimate should wait 4 s behind the queued job: %+v", got)
	}
	// A waiting video starts after the image, however long it has waited.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,origin,created_at,started_at,updated_at)
			VALUES (?1,'video','fixture-video','{}','done','composer',0,1000,7000),
			       (?1,'video','fixture-video','{}','queued','composer',0,NULL,0)`, me.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := apitest.ReadJSON[struct{ Wait float64 }](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Wait != 4 {
		t.Fatalf("estimate should not wait behind the queued video: %+v", got)
	}
	apitest.Request(t, f, "POST", path, `{"kind":"sound","model":"fixture-image","request":{}}`, nil, 400).Body.Close()
}
