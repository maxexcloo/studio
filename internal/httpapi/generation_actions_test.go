package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func actionStudio(t *testing.T) apitest.Fixture {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	return actionStudioAt(t, upstream.URL)
}

// actionStudioAt is actionStudio on the given Radiance.
func actionStudioAt(t *testing.T, url string) apitest.Fixture {
	t.Helper()
	return apitest.PluginStudio(t, url,
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}, "compare": compare.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "compare": {Enabled: true},
			"taste": {Enabled: true}})
}

func generated(t *testing.T, f apitest.Fixture, prompt string) items.Media {
	t.Helper()
	item, err := f.Files.Ingest(t.Context(), prompt, media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Model: radiancefake.ImageModel, Prompt: prompt, Width: 64, Height: 64, Settings: provenance.SettingsOf([]byte(`{"seed":7,"size":"64x64","num_inference_steps":4}`), nil, nil)},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))})
	if err != nil {
		t.Fatal(err)
	}
	return item
}

// recreate runs Recreate as account 1, as Chat and MCP do.
func recreate(t *testing.T, f apitest.Fixture, r jobrequest.Reuse, ids ...int64) ([]jobs.Job, []int64) {
	t.Helper()
	a, err := f.DB.Accounts.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	jobs, skipped, err := f.Queue.Recreate(t.Context(), a, ids, r)
	if err != nil {
		t.Fatal(err)
	}
	return jobs, skipped
}

func TestARunWithoutACountMakesTheDefaultCount(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"imageCount":3}`, nil, 200).Body.Close()
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202))
	if n := string(apitest.RequestOf(t, f, job.ID)["n"]); n != "3" {
		t.Fatalf("a run without a count should make the Settings › Models count: n=%q", n)
	}
	item := generated(t, f, "a wattle")
	other, _ := recreate(t, f, jobrequest.Reuse{Model: radiancefake.InpaintModel}, item.ID)
	if n := string(apitest.RequestOf(t, f, other[0].ID)["n"]); n != "3" {
		t.Fatalf("a run on another model without a count should make the default count: n=%q", n)
	}
}

func TestViewerActionsReuseAnimateEditMoreAndReport(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	item := generated(t, f, "a gum tree")

	again, _ := recreate(t, f, jobrequest.Reuse{SameSeed: true, Count: 3}, item.ID)
	if params := apitest.RequestOf(t, f, again[0].ID); len(again) != 1 || string(params["seed"]) != "7" || string(params["n"]) != "3" {
		t.Fatalf("Same Seed did not keep the seed and count: %+v %s", again, params)
	}
	upload := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Params: "{}", Width: 64, Height: 64, Created: 1000}})[0]
	if jobs, skipped := recreate(t, f, jobrequest.Reuse{}, item.ID, upload); len(jobs) != 1 || !slices.Equal(skipped, []int64{upload}) {
		t.Fatalf("Recreate should skip the upload and run the rest: %+v %v", jobs, skipped)
	}
	on, _ := recreate(t, f, jobrequest.Reuse{Kind: "video", Model: radiancefake.VideoModel, Count: 2}, item.ID)
	if params := apitest.RequestOf(t, f, on[0].ID); len(on) != 2 || on[0].Kind != "video" || params["seed"] != nil || params["size"] != nil {
		t.Fatalf("Recreate On carried the image model's settings: %+v %s", on, params)
	}
	repeated, _ := recreate(t, f, jobrequest.Reuse{Kind: "video", Model: radiancefake.VideoModel, Prompts: []string{"dawn", " ", "dusk"}, Count: 2}, item.ID)
	ran := []string{}
	for _, job := range repeated {
		ran = append(ran, string(apitest.RequestOf(t, f, job.ID)["prompt"]))
	}
	if want := []string{`"dawn"`, `"dawn"`, `"dusk"`, `"dusk"`}; !slices.Equal(ran, want) {
		t.Fatalf("each prompt's video should run Count times: %v", ran)
	}
	const animate = "/api/assistant/animate"
	body := func(extra string) string {
		return fmt.Sprintf(`{"ids":[%d],"model":"fixture-chat","seconds":5,"generationModel":%q%s}`, item.ID, radiancefake.VideoModel, extra)
	}
	apitest.Request(t, f, "POST", animate+"/prompts", body(`,"theme":"animate:unknown"`), nil, 400).Body.Close()
	apitest.Request(t, f, "POST", animate+"/prompts", body(`,"theme":"custom"`), nil, 400).Body.Close()
	apitest.Request(t, f, "POST", animate+"/prompts", body(`,"theme":"animate:action","modifiers":["animate:chase"]`), nil, 400).Body.Close()
	written := apitest.ReadJSON[struct{ Prompts []struct{ Prompt string } }](t,
		apitest.Request(t, f, "POST", animate+"/prompts", body(`,"theme":"animate:action"`), nil, 200))
	if len(written.Prompts) != 1 || written.Prompts[0].Prompt == "" {
		t.Fatalf("Animate wrote no motion prompt: %+v", written)
	}
	// Without a chosen length a clip runs 8 seconds, and each of several gets a prompt of its own.
	several := apitest.ReadJSON[struct {
		Prompts []struct{ Prompt string }
		Jobs    []jobs.Job
	}](t, apitest.Request(t, f, "POST", animate, strings.Replace(body(`,"count":2`), `"seconds":5,`, "", 1), nil, 202))
	if len(several.Prompts) != 2 || len(several.Jobs) != 2 || string(apitest.RequestOf(t, f, several.Jobs[1].ID)["seconds"]) != `"8"` {
		t.Fatalf("two clips of one picture: %+v", several)
	}
	// A large count shares a few prompts and still makes every clip asked for.
	many := apitest.ReadJSON[struct {
		Prompts []struct{ Prompt string }
		Jobs    []jobs.Job
	}](t, apitest.Request(t, f, "POST", animate, body(`,"count":19`), nil, 202))
	if len(many.Prompts) != 8 || len(many.Jobs) != 19 {
		t.Fatalf("19 clips of one picture made %d jobs from %d prompts", len(many.Jobs), len(many.Prompts))
	}
	queued := apitest.ReadJSON[struct{ Jobs []jobs.Job }](t, apitest.Request(t, f, "POST", animate, body(`,"prompt":"the branches sway"`), nil, 202))
	params := apitest.RequestOf(t, f, queued.Jobs[0].ID)
	if len(queued.Jobs) != 1 || queued.Jobs[0].Kind != "video" || string(params["prompt"]) != `"the branches sway"` ||
		string(params["seconds"]) != `"5"` || !slices.Equal(apitest.ReferencesOf(t, f, queued.Jobs[0].ID), []provenance.Reference{{ID: item.ID, Role: "start"}}) {
		t.Fatalf("Animate queued the wrong video: %+v %s", queued, params)
	}
	if animated := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", item.ID), "", nil, 200)); animated.Verdict != "star" {
		t.Fatalf("animating an image should like it, got verdict %q", animated.Verdict)
	}
	// Animating via Composer (start-frame reference without parentId/action) should also like it.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"the leaves stir","references":[{"id":%d,"role":"start"}]}}`, radiancefake.VideoModel, upload), nil, 202).Body.Close()
	if animated := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", upload), "", nil, 200)); animated.Verdict != "star" {
		t.Fatalf("animating via composer reference should like the image, got verdict %q", animated.Verdict)
	}

	themes := apitest.ReadJSON[struct{ Items []templates.Template }](t, apitest.Request(t, f, "GET", "/api/library/templates/change", "", nil, 200))
	if len(themes.Items) == 0 {
		t.Fatalf("change templates were not seeded: %d", len(themes.Items))
	}
	const assistant = "/api/assistant"
	edit := func(template, mode string, status int) {
		t.Helper()
		apitest.Request(t, f, "POST", assistant, fmt.Sprintf(`{"action":"ask-change","model":"fixture-chat","generationModel":%q,
			"settings":{"prompt":"a gum tree"},"templateId":%q,"mode":%q}`, radiancefake.ImageModel, template, mode), nil, status).Body.Close()
	}
	// The stub chat model answers a template's instruction with prose, which ask-change refuses.
	edit("change:relight", "edit", 502)
	edit("change:reframe", "edit", 400)
	edit("animate:action", "edit", 400)

	count := func() int {
		t.Helper()
		listed, err := f.DB.Jobs.ListJobs(t.Context(), 1, 0, 0, 100)
		if err != nil {
			t.Fatal(err)
		}
		return len(listed)
	}
	before := count()
	const change = "/api/assistant/edit"
	changed := func(fields string, status int) map[string]string {
		return apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", change, fmt.Sprintf(`{"id":%d,"model":"fixture-chat",%s}`, item.ID, fields), nil, status))
	}
	// A failed or empty rewrite queues nothing rather than rerunning the source without it.
	if refused := changed(`"template":"change:relight"`, 502); refused["error"] != "The text model returned an unusable reply" {
		t.Fatalf("failed edit hid the assistant's reason: %+v", refused)
	}
	changed(`"change":"fixture:reply {}"`, 400)
	// An edit runs only on a model whose card says it edits, rather than failing on Radiance.
	if refused := changed(`"mode":"edit","generationModel":"`+radiancefake.FramesVideoModel+`","change":"relight"`, 400); refused["error"] != "Choose a model that edits images" {
		t.Fatalf("an edit on a model that doesn't edit: %+v", refused)
	}
	if after := count(); after != before {
		t.Fatalf("a failed edit queued %d jobs", after-before)
	}
	edited := apitest.ReadJSON[struct{ Jobs []jobs.Job }](t, apitest.Request(t, f, "POST", change,
		fmt.Sprintf(`{"id":%d,"model":"fixture-chat","change":"fixture:reply {\"prompt\":\"a gum tree in golden light\"}"}`, item.ID), nil, 202))
	if params := apitest.RequestOf(t, f, edited.Jobs[0].ID); len(edited.Jobs) != 1 || string(params["prompt"]) != `"a gum tree in golden light"` ||
		!slices.Equal(apitest.ReferencesOf(t, f, edited.Jobs[0].ID), []provenance.Reference{{ID: item.ID, Role: "reference"}}) {
		t.Fatalf("Edit queued the wrong job: %+v %s", edited, params)
	}
	// A clip's edit runs on a video model that takes it as its reference clip.
	ingested, err := f.Files.Ingest(t.Context(), "a creek", media.Input{Record: items.Media{AccountID: 1, Kind: "video", MIME: "video/mp4", Model: radiancefake.VideoModel, Prompt: "a creek", Width: 64, Height: 64},
		Body: io.NopCloser(strings.NewReader("fixture clip"))})
	if err != nil {
		t.Fatal(err)
	}
	clip := ingested.ID
	if refused := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", change, fmt.Sprintf(`{"id":%d,"model":"fixture-chat","generationModel":%q,"change":"snow"}`, clip, radiancefake.VideoModel), nil, 400)); refused["error"] != "Choose a video model that takes a clip" {
		t.Fatalf("a clip's edit on a model that takes none: %+v", refused)
	}
	clipEdit := apitest.ReadJSON[struct{ Jobs []jobs.Job }](t, apitest.Request(t, f, "POST", change,
		fmt.Sprintf(`{"id":%d,"model":"fixture-chat","generationModel":%q,"change":"fixture:reply {\"prompt\":\"a creek in snow\"}"}`, clip, radiancefake.FramesVideoModel), nil, 202))
	if len(clipEdit.Jobs) != 1 || clipEdit.Jobs[0].Kind != "video" || clipEdit.Jobs[0].Action != "edit" ||
		!slices.Equal(apitest.ReferencesOf(t, f, clipEdit.Jobs[0].ID), []provenance.Reference{{ID: clip, Role: "video"}}) {
		t.Fatalf("a clip's edit queued the wrong job: %+v", clipEdit)
	}

	varied := generated(t, f, "a gum tree at dawn")
	more := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", "/api/assistant/more",
		fmt.Sprintf(`{"id":%d,"count":2,"model":"fixture-chat"}`, varied.ID), nil, 202))
	if len(more) != 2 || more[0].Prompt != "a gum tree at dawn in red" || more[1].Prompt != "a gum tree at dawn in blue" || *more[0].ParentID != varied.ID {
		t.Fatalf("More Like This queued the wrong prompts: %+v", more)
	}
	// Another model of the item's kind stands in for one no longer offered.
	moved := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", "/api/assistant/more",
		fmt.Sprintf(`{"id":%d,"count":1,"model":"fixture-chat","generationModel":%q}`, varied.ID, radiancefake.InpaintModel), nil, 202))
	if len(moved) != 1 || moved[0].Model != radiancefake.InpaintModel {
		t.Fatalf("More Like This ignored the model asked for: %+v", moved)
	}

	reportTarget := generated(t, f, "a eucalyptus")
	reported := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/media/%d/report", reportTarget.ID), `{"issue":"Hands: six fingers"}`, nil, 200))
	if reported.Verdict != "neutral" || reported.Review != "reviewed" || reported.Issue != "Hands: six fingers" {
		t.Fatalf("the reported issue was not recorded on its own: %+v", reported)
	}
	starred := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", reportTarget.ID), `{"verdict":"star"}`, nil, 200))
	if starred.Issue != "Hands: six fingers" || starred.Verdict != "star" {
		t.Fatalf("a star changed the report: %+v", starred)
	}
	if again := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/media/%d/report", reportTarget.ID), `{"issue":"Face"}`, nil, 200)); again.Verdict != "neutral" {
		t.Fatalf("a report kept the like: %+v", again)
	}
}

func TestComposerChecksComparisonsAndLoRAs(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	face := generated(t, f, "a portrait")
	type problems struct {
		Problems []struct{ Field, Message string }
	}
	check := func(body string) problems {
		t.Helper()
		return apitest.ReadJSON[problems](t, apitest.Request(t, f, "POST", "/api/jobs/check", body, nil, 200))
	}
	if got := check(fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":""}}`, radiancefake.ImageModel)); len(got.Problems) != 1 || got.Problems[0].Field != "request.prompt" {
		t.Fatalf("empty prompt not flagged: %+v", got)
	}
	if got := check(fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d},{"id":%d}]}}`, radiancefake.VideoModel, face.ID, face.ID+1)); len(got.Problems) != 1 || got.Problems[0].Field != "request.references" {
		t.Fatalf("too many references not flagged: %+v", got)
	}
	if got := check(fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"x"}}`, radiancefake.ImageModel)); len(got.Problems) != 0 {
		t.Fatalf("a valid request was blocked: %+v", got)
	}
	refused := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs",
		fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d},{"id":%d}]}}`, radiancefake.VideoModel, face.ID, face.ID), nil, 400))
	if refused["field"] != "request.references" {
		t.Fatalf("refused job did not name its field: %v", refused)
	}

	run := apitest.ReadJSON[struct{ JobIDs []int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":"a gum tree","vary":{"axis":"strength","lora":%q,"values":[-0.5,1],
		"base":{"kind":"image","model":%q,"settings":{"loras":[{"name":%q,"strength":0.8},{"name":"other","strength":0.3}]}}}}`,
		radiancefake.Adapter, radiancefake.ImageModel, radiancefake.Adapter), nil, 202))
	first, second := apitest.RequestOf(t, f, run.JobIDs[0]), apitest.RequestOf(t, f, run.JobIDs[1])
	if len(run.JobIDs) != 2 || string(first["seed"]) == "" || string(first["seed"]) != string(second["seed"]) ||
		string(first["loras"]) != fmt.Sprintf(`["%s:-0.5","other:0.3"]`, radiancefake.Adapter) {
		t.Fatalf("strength comparison did not share a seed or set the strength: %s %s", first, second)
	}
	prompts := apitest.ReadJSON[struct{ JobIDs []int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":"a gum tree","vary":{"axis":"prompt","values":["a gum tree","a wattle"],"base":{"kind":"image","model":%q}}}`,
		radiancefake.ImageModel), nil, 202))
	if string(apitest.RequestOf(t, f, prompts.JobIDs[1])["prompt"]) != `"a wattle"` {
		t.Fatal("prompt comparison lost the variant's prompt")
	}
	wild := apitest.ReadJSON[struct{ JobIDs []int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":"a {red|blue|gold} gum tree","vary":{"axis":"seed","values":[1,2],"base":{"kind":"image","model":%q,"settings":{"prompt":"a {red|blue|gold} gum tree"}}}}`,
		radiancefake.ImageModel), nil, 202))
	one, two := string(apitest.RequestOf(t, f, wild.JobIDs[0])["prompt"]), string(apitest.RequestOf(t, f, wild.JobIDs[1])["prompt"])
	if one != two || strings.Contains(one, "{") {
		t.Fatalf("a comparison's sides took different wildcards: %s and %s", one, two)
	}
}

func TestEveryRunLeadsWithItsLoRAsTriggerWordsAndAddsNegativesOnce(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	err := records.Import(t.Context(), f.DB, []records.Entry{
		{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Data: []byte(`{"kind":"image","defaults":{"guidance_scale":4,"negative_prompt":"blurry"}}`)},
		{Kind: "guides", ID: "sdxl", Name: "SDXL", Data: []byte(`{"instruction":"Write tags.","negative":"Blurry, watermark"}`)},
		{Kind: "loras", ID: radiancefake.Adapter, Name: "Glow", Data: []byte(`{"triggers":["ohwx","glow fx","OHWX"],"negative":"glow halo, watermark"}`)},
		{Kind: "loras", ID: "other", Name: "Weather", Data: []byte(`{"versionId":2,"civitai":{"modelVersions":[{"id":1,"trainedWords":["old"]},{"id":2,"trainedWords":["mist","rain"]}]}}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	// The prompt already says one trigger, in its own case and spacing, as the composer's does.
	const typed = "Glow  FX, a gum tree"
	run := apitest.ReadJSON[struct{ JobIDs []int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":%q,"vary":{"axis":"strength","lora":%q,"values":[0.5,1],
		"base":{"kind":"image","model":%q,"settings":{"loras":[{"name":%q,"strength":0.8},{"name":"other","strength":0.3,"triggers":["Rain"]}]}}}}`,
		typed, radiancefake.Adapter, radiancefake.ImageModel, radiancefake.Adapter), nil, 202))
	// The variants run at once and finish in either order.
	for finished := 0; finished < len(run.JobIDs); finished++ {
		apitest.Until(t, events, func(ev apitest.Event) bool {
			if ev.Kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.Data)
			}
			return ev.Kind == "job.done"
		})
	}
	for _, id := range run.JobIDs {
		done, err := f.DB.Jobs.Job(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		item, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		sent, _ := rec.sent("/v1/images/generations")
		if string(sent["negative_prompt"]) != `"blurry, watermark, glow halo"` || item.Settings.Negative != "blurry" || item.Settings.SentNegative != "blurry, watermark, glow halo" {
			t.Fatalf("the run should add the guide's and LoRAs' negatives once and keep the one asked for: %s %+v", sent["negative_prompt"], item.Settings)
		}
		if string(sent["prompt"]) != fmt.Sprintf("%q", "ohwx, rain, "+typed) || item.Prompt != typed || string(apitest.RequestOf(t, f, id)["prompt"]) != fmt.Sprintf("%q", typed) ||
			!slices.EqualFunc(item.Settings.LoRAs, []provenance.LoRA{{Name: radiancefake.Adapter, Strength: 0}, {Name: "other", Strength: 0.3, Triggers: []string{"Rain"}}},
				func(a, b provenance.LoRA) bool { return a.Name == b.Name && slices.Equal(a.Triggers, b.Triggers) }) {
			t.Fatalf("the run should lead with each missing chosen trigger once and keep the typed prompt and triggers: %s %q %s %+v",
				sent["prompt"], item.Prompt, apitest.RequestOf(t, f, id)["prompt"], item.Settings.LoRAs)
		}
	}
	usage := apitest.ReadJSON[struct {
		Items []struct {
			Name         string
			Uses, Latest int64
		}
	}](t, apitest.Request(t, f, "GET", "/api/library/loras/usage", "", nil, 200))
	if len(usage.Items) != 2 || usage.Items[0].Name != radiancefake.Adapter || usage.Items[0].Uses != 2 || usage.Items[0].Latest == 0 {
		t.Fatalf("each LoRA should count its runs and name the newest: %+v", usage.Items)
	}
}

func TestPromptAssistantStylesMenusAndNextSteps(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	const assistant = "/api/assistant"
	type menuItem struct{ Label, Brief, Request string }
	type draft struct {
		Text          string
		Steps, Motion []menuItem
	}
	ask := func(body string, status int) draft {
		t.Helper()
		return apitest.ReadJSON[draft](t, apitest.Request(t, f, "POST", assistant, body, nil, status))
	}

	improve := apitest.ReadJSON[struct{ Items []templates.Template }](t, apitest.Request(t, f, "GET", "/api/library/templates/improve", "", nil, 200))
	// Built-ins list in their seeded order, lightest first.
	if len(improve.Items) != 4 || improve.Items[0].ID != "improve:tidy" || improve.Items[3].ID != "improve:fix" {
		t.Fatalf("Improve Prompt styles: %+v", improve.Items)
	}
	rewrite := func(extra string, status int) draft {
		return ask(`{"action":"rewrite","model":"fixture-chat","generationModel":"`+radiancefake.ImageModel+`","prompt":"fixture:reply A gum tree, bark peeling."`+extra+`}`, status)
	}
	if styled := rewrite(`,"templateId":"improve:enhance"`, 200); styled.Text != "A gum tree, bark peeling." {
		t.Fatalf("styled rewrite: %+v", styled)
	}
	rewrite(`,"templateId":"change:relight"`, 400)
	rewrite(`,"templateId":"improve:enhance","mode":"edit"`, 400)

	apitest.Request(t, f, "PUT", "/api/library/items/styles/odd", `{"name":"Odd","data":{"kind":"change","instruction":"Tilt it.","group":"Odd"}}`, nil, 400).Body.Close()
	// Every template but a modifier or an uncensored one sits in a folder of its own kind.
	apitest.Request(t, f, "PUT", "/api/library/items/styles/loose", `{"name":"Loose","data":{"kind":"change","instruction":"Tilt it."}}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/styles/loose", `{"name":"Loose","data":{"kind":"animate","instruction":"Tilt it.","group":"Style"}}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/styles/brisk", `{"name":"Brisk","data":{"kind":"animate","instruction":"Move briskly.","modifier":true}}`, nil, 201).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/styles/tilt", `{"name":"Tilt","data":{"kind":"change","instruction":"Tilt it.","group":"Scene"}}`, nil, 201).Body.Close()
	changes := apitest.ReadJSON[struct{ Items []templates.Template }](t, apitest.Request(t, f, "GET", "/api/library/templates/change", "", nil, 200))
	groups := map[string]templates.TemplateGroup{}
	for _, style := range changes.Items {
		groups[style.ID] = style.Group
	}
	if groups["change:reframe"] != templates.GroupScene || groups["tilt"] != templates.GroupScene {
		t.Fatalf("change template groups: %+v", groups)
	}

	suggested := ask(`{"action":"suggest","model":"fixture-chat","prompt":`+strconv.Quote(`fixture:reply {"steps":[{"label":"Golden Hour","brief":"Warm low sun","request":"Light it with low golden sun."},{"label":"Empty"}]}`)+`}`, 200)
	if len(suggested.Steps) != 1 || suggested.Steps[0].Request != "Light it with low golden sun." {
		t.Fatalf("suggestions: %+v", suggested)
	}

	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Rain","brief":"Wet bark","request":"Add light rain."}],"motion":[{"approach":"action","label":"Leaves Fall","beats":["A leaf drifts down.","It lands on a sleeping dog."],"camera":"The camera follows it down."}]}`)
	next := func(extra string, status int) draft {
		return ask(fmt.Sprintf(`{"action":"next-steps","model":"fixture-chat","mediaId":%d%s}`, item.ID, extra), status)
	}
	if steps := next("", 200); len(steps.Steps) != 1 || steps.Steps[0].Label != "Add Rain" || steps.Motion != nil {
		t.Fatalf("next steps: %+v", steps)
	}
	if motion := next(`,"mode":"animate"`, 200); len(motion.Motion) != 1 || motion.Motion[0].Request != "A leaf drifts down. It lands on a sleeping dog. The camera follows it down." || motion.Steps != nil {
		t.Fatalf("animate next steps: %+v", motion)
	}
	if edits := next(`,"mode":"edit"`, 200); len(edits.Steps) != 1 || edits.Motion != nil {
		t.Fatalf("edit next steps: %+v", edits)
	}
	next(`,"mode":"upscale"`, 400)
	if _, err := f.DB.Items.DeleteMedia(t.Context(), 1, item.ID); err != nil {
		t.Fatal(err)
	}
	next("", 404)
	ask(`{"action":"next-steps","model":"fixture-chat","mediaId":999999}`, 404)
}

func TestNextStepsUseAResidentChatModelAndAreSaved(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var asked []string
	chatState := "resident"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == "GET" && r.URL.Path == "/v1/models":
			fmt.Fprintf(w, `{"data":[{"id":"fixture-large","state":"parked","capabilities":{"chat":true}},{"id":%q,"state":%q,"capabilities":{"chat":true}}]}`, radiancefake.ChatModel, chatState)
			return
		case r.URL.Path == "/v1/chat/completions":
			var body struct{ Model string }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			asked = append(asked, body.Model)
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	calls := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Rain","request":"Add light rain."}]}`)
	saved := fmt.Sprintf("/api/assistant/next-steps/%d?mode=recreate", item.ID)

	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "GET", saved, "", nil, 202).Body.Close()
	var first struct{ Steps []struct{ Label string } }
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.next-steps").Data, &first); err != nil {
		t.Fatal(err)
	}
	again := apitest.ReadJSON[struct{ Steps []struct{ Label string } }](t, apitest.Request(t, f, "GET", saved, "", nil, 200))
	// An unjudged Dream result is hidden but keeps its menus; other hidden items have none.
	apitest.Exec(t, f, "UPDATE media SET hidden=1, origin='dream' WHERE id=?", item.ID)
	apitest.Request(t, f, "GET", saved, "", nil, 200).Body.Close()
	apitest.Exec(t, f, "UPDATE media SET origin='composer' WHERE id=?", item.ID)
	apitest.Request(t, f, "GET", saved, "", nil, 404).Body.Close()
	apitest.Exec(t, f, "UPDATE media SET hidden=0 WHERE id=?", item.ID)
	if models := calls(); len(first.Steps) != 1 || !slices.Equal(models, []string{radiancefake.ChatModel}) || !reflect.DeepEqual(first, again) {
		t.Fatalf("next steps %+v then %+v asked %v, want the resident model once", first, again, models)
	}

	mu.Lock()
	chatState = "cold"
	mu.Unlock()
	apitest.Request(t, f, "POST", "/api/assistant", fmt.Sprintf(`{"action":"next-steps","model":"fixture-large","mediaId":%d,"mode":"edit"}`, item.ID), nil, 503).Body.Close()
	if models := calls(); len(models) != 1 {
		t.Fatalf("next steps loaded a model: %v", models)
	}
}

// Refreshing next steps leans somewhere new and away from the labels the menu showed.
func TestNextStepsRefreshAwayFromWhatTheyOffered(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var instructions []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			var body struct{ Messages []struct{ Content string } }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			instructions = append(instructions, body.Messages[0].Content)
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Rain","request":"Add light rain."}]}`)
	refresh := fmt.Sprintf(`{"action":"next-steps","mediaId":%d,"mode":"edit"}`, item.ID)
	apitest.Request(t, f, "POST", "/api/assistant", refresh, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/assistant", refresh, nil, 200).Body.Close()
	mu.Lock()
	defer mu.Unlock()
	if len(instructions) != 2 || strings.Contains(instructions[0], "Already offered") ||
		!strings.Contains(instructions[1], "Already offered, so suggest genuinely different ones instead: Add Rain.") {
		t.Fatalf("instructions %q, want the first grounded and the second to avoid Add Rain", instructions)
	}
}

// Motion ideas are paced to the length the Animate menu holds, and a chosen one's beats reach the
// motion writer in order.
func TestMotionIdeasFollowTheLengthAndReachTheWriter(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	system := ""
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			var body struct{ Messages []struct{ Content string } }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			system = body.Messages[0].Content
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"motion":[{"approach":"chain","label":"Leaves Fall","beats":["A branch snaps.","It drops on a kettle.","Steam scatters the birds."],"camera":"The camera tilts after it."}]}`)
	idea := ""
	for seconds, beats := range map[int]string{5: "2 or 3", 10: "3 or 4"} {
		apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"videoSeconds":%d}`, seconds), nil, 200).Body.Close()
		// Its own picture each time, as an idea already shown isn't offered again.
		item := item
		if seconds == 10 {
			item = generated(t, f, `fixture:reply {"motion":[{"approach":"chase","label":"Hat Gone","beats":["Wind takes a hat.","A boy sprints after it.","He dives into a hedge."],"camera":"The camera tracks beside him."}]}`)
		}
		draft := apitest.ReadJSON[struct{ Motion []struct{ Request string } }](t, apitest.Request(t, f, "POST", "/api/assistant",
			fmt.Sprintf(`{"action":"next-steps","model":%q,"mediaId":%d,"mode":"animate"}`, radiancefake.ChatModel, item.ID), nil, 200))
		mu.Lock()
		asked := system
		mu.Unlock()
		if !strings.Contains(asked, fmt.Sprintf("a %d second video clip", seconds)) || !strings.Contains(asked, `"beats": `+beats+" in time order") {
			t.Errorf("ideas for %d seconds asked with:\n%s", seconds, asked)
		}
		if len(draft.Motion) != 1 {
			t.Fatalf("ideas for %d seconds: %+v", seconds, draft)
		}
		idea = draft.Motion[0].Request
	}
	body, _ := json.Marshal(map[string]any{"ids": []int64{item.ID}, "model": radiancefake.ChatModel, "generationModel": radiancefake.VideoModel, "theme": "custom", "instruction": idea, "seconds": 10})
	apitest.Request(t, f, "POST", "/api/assistant/animate/prompts", string(body), nil, 200).Body.Close()
	mu.Lock()
	defer mu.Unlock()
	if !strings.Contains(system, "Instruction: "+idea) || !strings.Contains(system, "Build every event the person's instruction names, in its order") {
		t.Errorf("the writer's brief for %q:\n%s", idea, system)
	}
}

func TestNextStepsWorkFromTheItemAndTasteOnlyWhenSuggestionsUseIt(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var system string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			var body struct {
				Messages []struct{ Role, Content string }
			}
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			if len(body.Messages) > 0 && body.Messages[0].Role == "system" {
				mu.Lock()
				system = body.Messages[0].Content
				mu.Unlock()
			}
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Bite","request":"Take a bite out of it."}]}`)
	if _, err := f.DB.Items.Describe(t.Context(), item.ID, "test", items.Description{Title: "Red Apple",
		Caption: "A small red apple on a white table.", Tags: []string{"red apple", "white table"}}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"likes":{"text":"Cobbled lanes at dusk.","refs":[]}}`, nil, 200).Body.Close()
	writer := func(mode string) string {
		t.Helper()
		apitest.Request(t, f, "POST", "/api/assistant", fmt.Sprintf(`{"action":"next-steps","model":%q,"mediaId":%d,"mode":%q}`, radiancefake.ChatModel, item.ID, mode), nil, 200).Body.Close()
		mu.Lock()
		defer mu.Unlock()
		return system
	}
	for _, mode := range []string{"edit", "recreate"} {
		on := mode == "edit"
		if !on {
			apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"areas":["dream"]}`, nil, 200).Body.Close()
		}
		input := writer(mode)
		if !strings.Contains(input, "What it shows: A small red apple on a white table.") || !strings.Contains(input, "Tags: red apple, white table") {
			t.Errorf("%s next steps don't see the item:\n%s", mode, input)
		}
		if strings.Contains(input, "Cobbled lanes") != on {
			t.Errorf("%s next steps with Suggestions taste %v:\n%s", mode, on, input)
		}
	}
}

// cloudSteps is a Studio whose assistant model is answered by a gateway, and Radiance's chat
// models. ask asks for an image's next steps in a mode and returns its edit and motion labels,
// local lists the models Radiance was asked to chat with, and busy has Radiance report no resident
// chat model and a request running.
type cloudSteps struct {
	f     apitest.Fixture
	item  items.Media
	ask   func(mode string, status int) (steps, motion []string)
	local func() []string
	busy  func()
}

func cloudNextSteps(t *testing.T, gateway http.HandlerFunc) cloudSteps {
	t.Helper()
	fake := radiancefake.New()
	var mu sync.Mutex
	var asked []string
	busy := false
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		running := busy
		mu.Unlock()
		switch {
		case running && r.URL.Path == "/v1/models":
			fmt.Fprintf(w, `{"data":[{"id":%q,"state":"parked","capabilities":{"chat":true}}]}`, radiancefake.ChatModel)
			return
		case running && r.URL.Path == "/admin/fleet":
			fmt.Fprintf(w, `{"models":[{"id":%q,"state":"resident","in_flight":1,"waiting":0}]}`, radiancefake.ImageModel)
			return
		}
		if r.URL.Path == "/v1/chat/completions" {
			var body struct{ Model string }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			asked = append(asked, body.Model)
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	cloudServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[]}`)
			return
		}
		gateway(w, r)
	}))
	t.Cleanup(cloudServer.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": cloudServer.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	}, func(s *plugin.Services) {
		s.Assistant.Model, s.Assistant.Away = "cloud/fixture-text", "fixture-large"
	})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Fog","request":"Add morning fog."}]}`)
	labels := func(items []struct{ Label string }) []string {
		var out []string
		for _, item := range items {
			out = append(out, item.Label)
		}
		return out
	}
	ask := func(mode string, status int) ([]string, []string) {
		body := fmt.Sprintf(`{"action":"next-steps","model":%q,"mediaId":%d,"mode":%q}`, radiancefake.ChatModel, item.ID, mode)
		draft := apitest.ReadJSON[struct{ Steps, Motion []struct{ Label string } }](t, apitest.Request(t, f, "POST", "/api/assistant", body, nil, status))
		return labels(draft.Steps), labels(draft.Motion)
	}
	local := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
	return cloudSteps{f, item, ask, local, func() {
		mu.Lock()
		busy = true
		mu.Unlock()
	}}
}

// Next steps ask a cloud assistant model for a few short ideas per menu, one menu per call, surface
// its configuration errors, and while it is out write with a resident Radiance chat model without
// asking it again.
func TestNextStepsWriteWithACloudAssistantModelAndFallBackWhileItIsOut(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	type asked struct {
		model, menu, effort string
		tokens              int
	}
	var calls []asked
	statuses := []int{200, 200, 400, 429}
	c := cloudNextSteps(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model     string
			MaxTokens int    `json:"max_tokens"`
			Effort    string `json:"reasoning_effort"`
			Messages  []struct{ Content string }
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		menu := "steps"
		if strings.Contains(body.Messages[0].Content, `"motion"`) {
			menu = "motion"
		}
		if menu == "steps" && strings.Contains(body.Messages[0].Content, "up to ten") {
			t.Error("the steps instruction asks for more than four ideas")
		}
		mu.Lock()
		defer mu.Unlock()
		calls = append(calls, asked{body.Model, menu, body.Effort, body.MaxTokens})
		w.WriteHeader(statuses[len(calls)-1])
		var ideas []string
		for i := range 6 {
			ideas = append(ideas, fmt.Sprintf(`{"label":"Idea %d","request":"Change %d."}`, i, i))
		}
		if menu == "motion" {
			ideas = []string{`{"approach":"conversation","label":"Cup Lifts","beats":["She lifts the cup.","He warns her, \"Too hot.\""],"camera":"The camera pushes in."}`,
				`{"approach":"action","label":"Leap","beats":["The dancer leaps across the wet stage.","Water sprays the front row."],"camera":"The camera whip pans after him."}`,
				`{"approach":"twist","label":"Lights Out","beats":["The lamps fail.","A torch finds the piano on fire."],"camera":"The camera follows the beam."}`,
				`{"approach":"arrival","label":"Goat","beats":["A goat trots on stage.","It eats the sheet music."],"camera":"The camera pans with it."}`,
				`{"approach":"tense","label":"Loose Rope","beats":["A rope frays overhead.","The sandbag drops beside the drummer."],"camera":"The camera tilts down."}`,
				`{"approach":"travel","label":"Out the Door","beats":["The waiter runs outside.","A taxi soaks his apron."],"camera":"The camera tracks behind him."}`}
		}
		reply, _ := json.Marshal("<think>Four {ideas}.</think>```json\n{\"" + menu + "\":[" + strings.Join(ideas, ",") + "]}\n```")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, reply)
	})
	ask, local := c.ask, c.local
	four := []string{"Idea 0", "Idea 1", "Idea 2", "Idea 3"}
	if steps, motion := ask("edit", 200); !slices.Equal(steps, four) || motion != nil {
		t.Fatalf("edit next steps %v, motion %v, want four steps", steps, motion)
	}
	if steps, motion := ask("animate", 200); steps != nil || len(motion) != 6 {
		t.Fatalf("animate next steps %v, motion %v, want six motion ideas", steps, motion)
	}
	mu.Lock()
	menus := []string{}
	for _, call := range calls {
		if call.model != "cloud/fixture-text" || call.effort != "none" || call.tokens < 1 || call.tokens > 4500 {
			t.Errorf("asked the gateway %+v, want the cloud model with a short reply and no reasoning", call)
		}
		menus = append(menus, call.menu)
	}
	mu.Unlock()
	if !slices.Equal(menus, []string{"steps", "motion"}) {
		t.Fatalf("asked the gateway for %v, want one menu per call", menus)
	}
	ask("edit", 500)
	for range 2 {
		if steps, _ := ask("edit", 200); !slices.Equal(steps, []string{"Add Fog"}) {
			t.Fatalf("next steps while the cloud model is out: %v", steps)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 4 || !slices.Equal(local(), []string{radiancefake.ChatModel, radiancefake.ChatModel}) {
		t.Fatalf("asked the gateway %d times and Radiance %v, want 4 and the resident model twice", len(calls), local())
	}
}

// A cloud assistant model slower than CloudWait counts as out. Not parallel: it changes CloudWait,
// which every other test's asks read.
func TestNextStepsFallBackWhenTheCloudModelIsSlow(t *testing.T) {
	wait := radiance.CloudWait
	radiance.CloudWait = 50 * time.Millisecond
	t.Cleanup(func() { radiance.CloudWait = wait })
	release := make(chan struct{})
	c := cloudNextSteps(t, func(http.ResponseWriter, *http.Request) { <-release })
	t.Cleanup(func() { close(release) })
	if steps, _ := c.ask("edit", 200); !slices.Equal(steps, []string{"Add Fog"}) || !slices.Equal(c.local(), []string{radiancefake.ChatModel}) {
		t.Fatalf("next steps %v from Radiance %v, want the resident model's", steps, c.local())
	}
}

// The viewer's next steps are written once in the background, past the request that asked for
// them, so a slow cloud model answers rather than Radiance; a reply with reasoning and a fence
// still reads.
func TestNextStepsAreWrittenInTheBackground(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	var asked atomic.Int32
	c := cloudNextSteps(t, func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		<-release
		reply, _ := json.Marshal("<think>Maybe {\"steps\": []}?</think>\n```json\n{\"steps\":[{\"label\":\"Add Snow\",\"request\":\"Add falling snow.\"}]}\n```")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, reply)
	})
	saved := fmt.Sprintf("/api/assistant/next-steps/%d?mode=edit", c.item.ID)
	events := apitest.Stream(t, c.f, "")
	for range 2 {
		if pending := apitest.ReadJSON[struct{ Status string }](t, apitest.Request(t, c.f, "GET", saved, "", nil, 202)); pending.Status != "writing" {
			t.Fatalf("pending next steps: %+v", pending)
		}
	}
	close(release)
	var written struct {
		MediaID int64
		Mode    string
		Steps   []struct{ Label string }
		Error   string
	}
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.next-steps").Data, &written); err != nil {
		t.Fatal(err)
	}
	if written.MediaID != c.item.ID || written.Mode != "edit" || len(written.Steps) != 1 || written.Steps[0].Label != "Add Snow" || written.Error != "" {
		t.Fatalf("next steps event: %+v", written)
	}
	if again := apitest.ReadJSON[struct{ Steps []struct{ Label string } }](t, apitest.Request(t, c.f, "GET", saved, "", nil, 200)); !reflect.DeepEqual(again.Steps, written.Steps) {
		t.Fatalf("saved next steps %+v, want the event's", again)
	}
	if n := asked.Load(); n != 1 || len(c.local()) != 0 {
		t.Fatalf("asked the gateway %d times and Radiance %v, want the gateway once", n, c.local())
	}
}

// When the cloud model is out and Radiance has no chat model open and other work running, next
// steps aren't available yet rather than failing or holding that work up.
func TestNextStepsAreNotAvailableWhileNothingCanWriteThem(t *testing.T) {
	t.Parallel()
	c := cloudNextSteps(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) })
	c.busy()
	saved := fmt.Sprintf("/api/assistant/next-steps/%d?mode=edit", c.item.ID)
	events := apitest.Stream(t, c.f, "")
	apitest.Request(t, c.f, "GET", saved, "", nil, 202).Body.Close()
	var written struct{ Error string }
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.next-steps").Data, &written); err != nil {
		t.Fatal(err)
	}
	problem := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, c.f, "GET", saved, "", nil, 503))
	if written.Error != "No text model is free right now" || problem.Error != written.Error || len(c.local()) != 0 {
		t.Fatalf("next steps event %+v then %+v after asking Radiance %v, want no chat model free", written, problem, c.local())
	}
}

// An edit or clip whose source is deleted says so on its own, before anything is written, and is
// skipped among several.
func TestARunSaysWhenItsSourceIsDeleted(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	a, err := f.DB.Accounts.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	source, kept := generated(t, f, "a harbour"), generated(t, f, "a creek")
	refs := fmt.Sprintf(`[{"id":%d,"role":"reference"}]`, source.ID)
	edited, _ := recreate(t, f, jobrequest.Reuse{Settings: provenance.Settings{References: []provenance.Reference{{ID: source.ID, Role: "reference"}}}}, kept.ID)
	var item int64
	for deadline := time.Now().Add(20 * time.Second); item == 0; time.Sleep(20 * time.Millisecond) {
		job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d", edited[0].ID), "", nil, 200))
		if len(job.Results) > 0 {
			item = job.Results[0].ID
		} else if time.Now().After(deadline) {
			t.Fatalf("the edit ended %s", job.Status)
		}
	}
	if _, err := f.DB.Items.DeleteMedia(t.Context(), 1, source.ID); err != nil {
		t.Fatal(err)
	}
	for name, r := range map[string]jobrequest.Reuse{"its own model": {}, "another model": {Model: radiancefake.InpaintModel}, "a recipe": {Recipe: true}} {
		if jobs, skipped := recreate(t, f, r, item, kept.ID); len(jobs) != 1 || *jobs[0].ParentID != kept.ID || !slices.Equal(skipped, []int64{item}) {
			t.Errorf("%s: ran %+v and skipped %v", name, jobs, skipped)
		}
		if _, _, err := f.Queue.Recreate(t.Context(), a, []int64{item}, r); err == nil || plugin.ToolRefusal(err) != failures.ErrSourceGone.Error() {
			t.Errorf("%s: alone it fails with %v", name, err)
		}
	}
	// The item itself is still there to edit.
	if jobs, _ := recreate(t, f, jobrequest.Reuse{Reference: true}, item); len(jobs) != 1 {
		t.Errorf("an edit of it ran %+v", jobs)
	}
	for path, body := range map[string]string{
		"/api/jobs":           fmt.Sprintf(`{"kind":"image","model":%q,"parentId":%d,"action":"recreate","request":{"prompt":"a creek","references":%s}}`, radiancefake.ImageModel, item, refs),
		"/api/assistant/more": fmt.Sprintf(`{"id":%d,"model":"fixture-chat"}`, item),
		"/api/assistant/edit": fmt.Sprintf(`{"id":%d,"model":"fixture-chat","mode":"recreate","change":"at dusk"}`, item),
		"/api/plugins/compare/comparisons": fmt.Sprintf(`{"prompt":"a creek","sourceId":%d,"mediaIds":[%d],"variants":[{"kind":"image","model":%q,"settings":{"references":%s}}]}`,
			item, item, radiancefake.ImageModel, refs),
	} {
		if got := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, f, "POST", path, body, nil, 400)); got.Error != failures.ErrSourceGone.Error() {
			t.Errorf("%s answers %q", path, got.Error)
		}
	}
}
