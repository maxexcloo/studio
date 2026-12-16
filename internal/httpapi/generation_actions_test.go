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
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/people"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func actionStudio(t *testing.T) fixture {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	return actionStudioAt(t, upstream.URL)
}

// actionStudioAt is actionStudio on the given Radiance.
func actionStudioAt(t *testing.T, url string) fixture {
	t.Helper()
	return pluginStudio(t, url,
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}, "compare": compare.Plugin{}, "people": people.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "library": {Enabled: true}, "compare": {Enabled: true},
			"people": {Enabled: true}, "taste": {Enabled: true}})
}

func generated(t *testing.T, f fixture, prompt string) store.Media {
	t.Helper()
	item, err := f.files.Ingest(t.Context(), prompt, media.Input{Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Model: radiancefake.ImageModel, Prompt: prompt, Width: 64, Height: 64, Settings: store.SettingsOf([]byte(`{"seed":7,"size":"64x64","num_inference_steps":4}`), nil, nil)},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(png)))})
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func requestOf(t *testing.T, f fixture, id int64) map[string]json.RawMessage {
	t.Helper()
	job, err := f.db.JobRequest(t.Context(), 1, id)
	if err != nil {
		t.Fatal(err)
	}
	var params map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &params); err != nil {
		t.Fatal(err)
	}
	return params
}

// referencesOf reads the gallery images a job sends with its request.
func referencesOf(t *testing.T, f fixture, id int64) []store.Reference {
	t.Helper()
	job, err := f.db.JobRequest(t.Context(), 1, id)
	if err != nil {
		t.Fatal(err)
	}
	return job.References
}

type recreated struct {
	Jobs    []store.Job
	Skipped []int64
}

func TestARunWithoutACountMakesTheDefaultCount(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	request(t, f, "PATCH", "/api/preferences", `{"imageCount":3}`, nil, 200).Body.Close()
	job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202))
	if n := string(requestOf(t, f, job.ID)["n"]); n != "3" {
		t.Fatalf("a run without a count should make the Settings › Defaults count: n=%q", n)
	}
	item := generated(t, f, "a wattle")
	other := readJSON[recreated](t, request(t, f, "POST", "/api/media/recreate",
		fmt.Sprintf(`{"ids":[%d],"model":%q}`, item.ID, radiancefake.InpaintModel), nil, 202)).Jobs
	if n := string(requestOf(t, f, other[0].ID)["n"]); n != "3" {
		t.Fatalf("a run on another model without a count should make the default count: n=%q", n)
	}
}

func TestViewerActionsReuseAnimateEditMoreAndReport(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	item := generated(t, f, "a gum tree")

	again := readJSON[recreated](t, request(t, f, "POST", "/api/media/recreate",
		fmt.Sprintf(`{"ids":[%d],"sameSeed":true,"count":3}`, item.ID), nil, 202)).Jobs
	if params := requestOf(t, f, again[0].ID); len(again) != 1 || string(params["seed"]) != "7" || string(params["n"]) != "3" {
		t.Fatalf("Same Seed did not keep the seed and count: %+v %s", again, params)
	}
	upload := addItems(t, f, []fixtureItem{{"image", "", "", "{}", 64, 64, 1000}})[0]
	mixed := readJSON[recreated](t, request(t, f, "POST", "/api/media/recreate", fmt.Sprintf(`{"ids":[%d,%d]}`, item.ID, upload), nil, 202))
	if len(mixed.Jobs) != 1 || !slices.Equal(mixed.Skipped, []int64{upload}) {
		t.Fatalf("Recreate should skip the upload and run the rest: %+v", mixed)
	}
	request(t, f, "POST", "/api/media/recreate", fmt.Sprintf(`{"ids":[%d]}`, upload), nil, 400).Body.Close()
	on := readJSON[recreated](t, request(t, f, "POST", "/api/media/recreate",
		fmt.Sprintf(`{"ids":[%d],"kind":"video","model":%q,"count":2}`, item.ID, radiancefake.VideoModel), nil, 202)).Jobs
	if params := requestOf(t, f, on[0].ID); len(on) != 2 || on[0].Kind != "video" || params["seed"] != nil || params["size"] != nil {
		t.Fatalf("Recreate On carried the image model's settings: %+v %s", on, params)
	}
	const recreateOn = "/api/plugins/compare/comparisons/recreate"
	request(t, f, "POST", recreateOn, fmt.Sprintf(`{"mediaId":%d,"model":%q}`, item.ID, item.Model), nil, 400).Body.Close()
	paired := readJSON[struct {
		Prompt   string
		Variants []struct {
			Label, Model string
			JobID        *int64
			Media        []struct{ ID int64 }
		}
	}](t, request(t, f, "POST", recreateOn, fmt.Sprintf(`{"mediaId":%d,"model":%q}`, item.ID, radiancefake.InpaintModel), nil, 201))
	if len(paired.Variants) != 2 || paired.Prompt != item.Prompt || paired.Variants[0].Label != "Original" ||
		!slices.Equal(mediaIDs(paired.Variants[0].Media), []int64{item.ID}) || paired.Variants[1].Model != radiancefake.InpaintModel || paired.Variants[1].JobID == nil {
		t.Fatalf("paired Recreate On: %+v", paired)
	}
	job, err := f.db.JobRequest(t.Context(), 1, *paired.Variants[1].JobID)
	if params := requestOf(t, f, job.ID); err != nil || job.ParentID == nil || *job.ParentID != item.ID ||
		string(params["seed"]) != "7" || string(params["size"]) != `"64x64"` || string(params["prompt"]) != `"a gum tree"` {
		t.Fatalf("paired Recreate On queued the wrong version: %+v %s", job, params)
	}

	const animate = "/api/plugins/chat/animate"
	body := func(extra string) string {
		return fmt.Sprintf(`{"ids":[%d],"model":"fixture-chat","generationModel":%q,"seconds":5%s}`, item.ID, radiancefake.VideoModel, extra)
	}
	request(t, f, "POST", animate+"/prompts", body(`,"theme":"animate:unknown"`), nil, 400).Body.Close()
	request(t, f, "POST", animate+"/prompts", body(`,"theme":"custom"`), nil, 400).Body.Close()
	request(t, f, "POST", animate+"/prompts", body(`,"theme":"animate:action","modifiers":["animate:reveal"]`), nil, 400).Body.Close()
	written := readJSON[struct{ Prompts []struct{ Prompt string } }](t,
		request(t, f, "POST", animate+"/prompts", body(`,"theme":"animate:action"`), nil, 200))
	if len(written.Prompts) != 1 || written.Prompts[0].Prompt == "" {
		t.Fatalf("Animate wrote no motion prompt: %+v", written)
	}
	queued := readJSON[struct{ Jobs []store.Job }](t, request(t, f, "POST", animate, body(`,"prompt":"the branches sway"`), nil, 202))
	params := requestOf(t, f, queued.Jobs[0].ID)
	if len(queued.Jobs) != 1 || queued.Jobs[0].Kind != "video" || string(params["prompt"]) != `"the branches sway"` ||
		string(params["seconds"]) != `"5"` || !slices.Equal(referencesOf(t, f, queued.Jobs[0].ID), []store.Reference{{ID: item.ID, Role: "start"}}) {
		t.Fatalf("Animate queued the wrong video: %+v %s", queued, params)
	}

	themes := readJSON[struct{ Items []library.Style }](t, request(t, f, "GET", "/api/plugins/library/styles/change", "", nil, 200))
	if len(themes.Items) < 10 {
		t.Fatalf("change templates were not seeded: %d", len(themes.Items))
	}
	const assistant = "/api/plugins/chat/assistant"
	edit := func(template, mode string, status int) {
		t.Helper()
		request(t, f, "POST", assistant, fmt.Sprintf(`{"action":"ask-change","model":"fixture-chat","generationModel":%q,
			"settings":{"prompt":"a gum tree"},"templateId":%q,"mode":%q}`, radiancefake.ImageModel, template, mode), nil, status).Body.Close()
	}
	// The stub chat model answers a template's instruction with prose, which ask-change refuses.
	edit("change:relight", "edit", 502)
	edit("change:wider", "edit", 400)
	edit("animate:action", "edit", 400)

	jobs := func() int {
		t.Helper()
		listed, err := f.db.ListJobs(t.Context(), 1, 0, 0, 100)
		if err != nil {
			t.Fatal(err)
		}
		return len(listed)
	}
	before := jobs()
	const change = "/api/plugins/chat/edit"
	changed := func(fields string, status int) map[string]string {
		return readJSON[map[string]string](t, request(t, f, "POST", change, fmt.Sprintf(`{"id":%d,"model":"fixture-chat",%s}`, item.ID, fields), nil, status))
	}
	// A failed or empty rewrite queues nothing rather than rerunning the source without it.
	if refused := changed(`"template":"change:relight"`, 502); refused["error"] != "The chat model returned an unusable reply" {
		t.Fatalf("failed edit hid the assistant's reason: %+v", refused)
	}
	changed(`"change":"fixture:reply {}"`, 400)
	// An edit runs only on a model whose card says it edits, rather than failing on Radiance.
	if refused := changed(`"mode":"edit","generationModel":"`+radiancefake.FramesVideoModel+`","change":"relight"`, 400); refused["error"] != "Choose a model that edits images" {
		t.Fatalf("an edit on a model that doesn't edit: %+v", refused)
	}
	if after := jobs(); after != before {
		t.Fatalf("a failed edit queued %d jobs", after-before)
	}
	edited := readJSON[struct{ Jobs []store.Job }](t, request(t, f, "POST", change,
		fmt.Sprintf(`{"id":%d,"model":"fixture-chat","change":"fixture:reply {\"prompt\":\"a gum tree in golden light\"}"}`, item.ID), nil, 202))
	if params := requestOf(t, f, edited.Jobs[0].ID); len(edited.Jobs) != 1 || string(params["prompt"]) != `"a gum tree in golden light"` ||
		!slices.Equal(referencesOf(t, f, edited.Jobs[0].ID), []store.Reference{{ID: item.ID, Role: "reference"}}) {
		t.Fatalf("Edit queued the wrong job: %+v %s", edited, params)
	}

	varied := generated(t, f, `fixture:reply {"prompts":["a gum tree at dawn","a gum tree at dusk","a third"]}`)
	more := readJSON[[]store.Job](t, request(t, f, "POST", "/api/plugins/chat/more",
		fmt.Sprintf(`{"id":%d,"count":2,"model":"fixture-chat"}`, varied.ID), nil, 202))
	if len(more) != 2 || more[0].Prompt != "a gum tree at dawn" || more[1].Prompt != "a gum tree at dusk" || *more[0].ParentID != varied.ID {
		t.Fatalf("More Like This queued the wrong prompts: %+v", more)
	}

	reported := readJSON[store.Media](t, request(t, f, "POST", fmt.Sprintf("/api/media/%d/report", item.ID), `{"issue":"Hands: six fingers"}`, nil, 200))
	if reported.Verdict != "neutral" || reported.Review != "reviewed" || reported.Issue != "Hands: six fingers" {
		t.Fatalf("the reported issue was not recorded on its own: %+v", reported)
	}
	starred := readJSON[store.Media](t, request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", item.ID), `{"verdict":"star"}`, nil, 200))
	if starred.Issue != "Hands: six fingers" || starred.Verdict != "star" {
		t.Fatalf("a star changed the report: %+v", starred)
	}
}

func TestComposerPeopleChecksComparisonsAndLoRAs(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	face := generated(t, f, "a portrait")
	request(t, f, "PUT", "/api/plugins/library/items/people/ann", fmt.Sprintf(
		`{"name":"Ann Lee","description":"a tall woman with red hair","data":{"referenceIds":[%d]}}`, face.ID), nil, 201).Body.Close()
	events := stream(t, f, "")
	// run queues a job and returns its typed request, its result and the request Radiance received
	// at path.
	generateRun := func(kind, model, prompt, path string) (map[string]json.RawMessage, store.Media, map[string]json.RawMessage) {
		t.Helper()
		job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs",
			fmt.Sprintf(`{"kind":%q,"model":%q,"request":{"prompt":%q}}`, kind, model, prompt), nil, 202))
		until(t, events, func(ev event) bool {
			if ev.kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.data)
			}
			return ev.kind == "job.done" && strings.Contains(string(ev.data), fmt.Sprintf(`"id":%d,`, job.ID))
		})
		done, err := f.db.Job(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		item, err := f.db.Media(t.Context(), 1, done.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		sent, _ := rec.sent(path)
		return requestOf(t, f, job.ID), item, sent
	}
	typed, item, sent := generateRun("image", radiancefake.ImageModel, "@ann lee waves beside @Annie and mail@Ann Lee", "/v1/images/edits")
	if typed["references"] != nil || item.Prompt != "@ann lee waves beside @Annie and mail@Ann Lee" || !strings.Contains(string(sent["prompt"]),
		"The person from reference image 1, a tall woman with red hair, with the same face, hair and build. the person from reference image 1 waves beside @Annie and mail@Ann Lee") {
		t.Fatalf("an image edit model did not keep the mentioned face, or the typed prompt was lost: %s %q %s", typed, item.Prompt, sent)
	}
	_, _, sent = generateRun("video", radiancefake.VideoModel, "@Ann Lee walks", "/v1/videos")
	if string(sent["prompt"]) != `"Ann Lee, a tall woman with red hair walks"` {
		t.Fatalf("a video model did not get the person in words: %s", sent)
	}

	type problems struct {
		Problems []struct{ Field, Message string }
	}
	check := func(body string) problems {
		t.Helper()
		return readJSON[problems](t, request(t, f, "POST", "/api/jobs/check", body, nil, 200))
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
	refused := readJSON[map[string]string](t, request(t, f, "POST", "/api/jobs",
		fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d},{"id":%d}]}}`, radiancefake.VideoModel, face.ID, face.ID), nil, 400))
	if refused["field"] != "request.references" {
		t.Fatalf("refused job did not name its field: %v", refused)
	}

	run := readJSON[struct{ JobIDs []int64 }](t, request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":"a gum tree","vary":{"axis":"strength","lora":%q,"values":[0.5,1],
		"base":{"kind":"image","model":%q,"settings":{"loras":[{"name":%q,"strength":0.8},{"name":"other","strength":0.3}]}}}}`,
		radiancefake.Adapter, radiancefake.ImageModel, radiancefake.Adapter), nil, 202))
	first, second := requestOf(t, f, run.JobIDs[0]), requestOf(t, f, run.JobIDs[1])
	if len(run.JobIDs) != 2 || string(first["seed"]) == "" || string(first["seed"]) != string(second["seed"]) ||
		string(first["loras"]) != fmt.Sprintf(`["%s:0.5","other:0.3"]`, radiancefake.Adapter) {
		t.Fatalf("strength comparison did not share a seed or set the strength: %s %s", first, second)
	}
	prompts := readJSON[struct{ JobIDs []int64 }](t, request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":"a gum tree","vary":{"axis":"prompt","values":["a gum tree","a wattle"],"base":{"kind":"image","model":%q}}}`,
		radiancefake.ImageModel), nil, 202))
	if string(requestOf(t, f, prompts.JobIDs[1])["prompt"]) != `"a wattle"` {
		t.Fatal("prompt comparison lost the variant's prompt")
	}

	ratings := readJSON[struct {
		Items []struct{ Name, Rating string }
	}](t, request(t, f, "PUT", "/api/plugins/library/loras/ratings",
		`{"ratings":[{"name":"a","rating":"star"},{"name":"b","rating":"hide"},{"name":"a","rating":null}]}`, nil, 200))
	if len(ratings.Items) != 1 || ratings.Items[0].Name != "b" || ratings.Items[0].Rating != "hide" {
		t.Fatalf("LoRA ratings: %+v", ratings)
	}
	request(t, f, "PUT", "/api/plugins/library/items/presets/stack",
		`{"name":"Soft Stack","data":{"parts":["loras"],"family":"qwen","loras":[{"name":"a","strength":0.7}]}}`, nil, 201).Body.Close()
	request(t, f, "PUT", "/api/plugins/library/items/presets/empty",
		`{"name":"Empty Stack","data":{"parts":["loras"],"family":"qwen","loras":[]}}`, nil, 400).Body.Close()
	// A preset may keep parts without a model, such as only its prompt.
	request(t, f, "PUT", "/api/plugins/library/items/presets/words",
		`{"name":"Words","data":{"kind":"image","parts":["prompt"],"prompt":"a lighthouse at dusk"}}`, nil, 201).Body.Close()
}

func TestEveryRunLeadsWithItsLoRAsTriggerWordsAndAddsNegativesOnce(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	err := library.Import(t.Context(), f.db, []library.Entry{
		{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Data: []byte(`{"kind":"image","defaults":{"guidance_scale":4,"negative_prompt":"blurry"}}`)},
		{Kind: "guides", ID: "sdxl", Name: "SDXL", Data: []byte(`{"instruction":"Write tags.","negative":"Blurry, watermark"}`)},
		{Kind: "loras", ID: radiancefake.Adapter, Name: "Glow", Data: []byte(`{"triggers":["ohwx","glow fx","OHWX"],"negative":"glow halo, watermark"}`)},
		{Kind: "loras", ID: "other", Name: "Weather", Data: []byte(`{"versionId":2,"civitai":{"modelVersions":[{"id":1,"trainedWords":["old"]},{"id":2,"trainedWords":["mist","rain"]}]}}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	events := stream(t, f, "")
	// The prompt already says one trigger, in its own case and spacing, as the composer's does.
	const typed = "Glow  FX, a gum tree"
	run := readJSON[struct{ JobIDs []int64 }](t, request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":%q,"vary":{"axis":"strength","lora":%q,"values":[0.5,1],
		"base":{"kind":"image","model":%q,"settings":{"loras":[{"name":%q,"strength":0.8},{"name":"other","strength":0.3,"triggers":["Rain"]}]}}}}`,
		typed, radiancefake.Adapter, radiancefake.ImageModel, radiancefake.Adapter), nil, 202))
	// The variants run at once and finish in either order.
	for finished := 0; finished < len(run.JobIDs); finished++ {
		until(t, events, func(ev event) bool {
			if ev.kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.data)
			}
			return ev.kind == "job.done"
		})
	}
	for _, id := range run.JobIDs {
		done, err := f.db.Job(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		item, err := f.db.Media(t.Context(), 1, done.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		sent, _ := rec.sent("/v1/images/generations")
		if string(sent["negative_prompt"]) != `"blurry, watermark, glow halo"` || item.Settings.Negative != "blurry" || item.Settings.SentNegative != "blurry, watermark, glow halo" {
			t.Fatalf("the run should add the guide's and LoRAs' negatives once and keep the one asked for: %s %+v", sent["negative_prompt"], item.Settings)
		}
		if string(sent["prompt"]) != fmt.Sprintf("%q", "ohwx, rain, "+typed) || item.Prompt != typed || string(requestOf(t, f, id)["prompt"]) != fmt.Sprintf("%q", typed) ||
			!slices.EqualFunc(item.Settings.LoRAs, []store.LoRA{{Name: radiancefake.Adapter, Strength: 0}, {Name: "other", Strength: 0.3, Triggers: []string{"Rain"}}},
				func(a, b store.LoRA) bool { return a.Name == b.Name && slices.Equal(a.Triggers, b.Triggers) }) {
			t.Fatalf("the run should lead with each missing chosen trigger once and keep the typed prompt and triggers: %s %q %s %+v",
				sent["prompt"], item.Prompt, requestOf(t, f, id)["prompt"], item.Settings.LoRAs)
		}
	}
	usage := readJSON[struct {
		Items []struct {
			Name         string
			Uses, Latest int64
		}
	}](t, request(t, f, "GET", "/api/plugins/library/loras/usage", "", nil, 200))
	if len(usage.Items) != 2 || usage.Items[0].Name != radiancefake.Adapter || usage.Items[0].Uses != 2 || usage.Items[0].Latest == 0 {
		t.Fatalf("each LoRA should count its runs and name the newest: %+v", usage.Items)
	}
}

func TestPromptAssistantStylesMenusAndNextSteps(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	const assistant = "/api/plugins/chat/assistant"
	type menuItem struct{ Label, Brief, Prompt, Request string }
	type draft struct {
		Text                 string
		Ideas, Steps, Motion []menuItem
	}
	ask := func(body string, status int) draft {
		t.Helper()
		return readJSON[draft](t, request(t, f, "POST", assistant, body, nil, status))
	}

	improve := readJSON[struct{ Items []library.Style }](t, request(t, f, "GET", "/api/plugins/library/styles/improve", "", nil, 200))
	if len(improve.Items) != 13 || !slices.ContainsFunc(improve.Items, func(s library.Style) bool { return s.ID == "improve:tidy" }) {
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

	request(t, f, "PUT", "/api/plugins/library/items/styles/odd", `{"name":"Odd","data":{"kind":"change","instruction":"Tilt it.","group":"Odd"}}`, nil, 400).Body.Close()
	request(t, f, "PUT", "/api/plugins/library/items/styles/tilt", `{"name":"Tilt","data":{"kind":"change","instruction":"Tilt it.","group":"Reframe"}}`, nil, 201).Body.Close()
	changes := readJSON[struct{ Items []library.Style }](t, request(t, f, "GET", "/api/plugins/library/styles/change", "", nil, 200))
	groups := map[string]library.StyleGroup{}
	for _, style := range changes.Items {
		groups[style.ID] = style.Group
	}
	if groups["change:wider"] != library.GroupReframe || groups["tilt"] != library.GroupReframe {
		t.Fatalf("change template groups: %+v", groups)
	}

	ideas := ask(`{"action":"ideas","model":"fixture-chat","prompt":`+strconv.Quote(`fixture:reply {"ideas":[{"label":"Dawn Gum","brief":"Mist in the valley","prompt":"a gum tree at dawn"},{"label":"dawn gum!","prompt":"another"},{"label":"No Prompt"}]}`)+`}`, 200)
	if len(ideas.Ideas) != 1 || ideas.Ideas[0] != (menuItem{Label: "Dawn Gum", Brief: "Mist in the valley", Prompt: "a gum tree at dawn"}) {
		t.Fatalf("ideas: %+v", ideas)
	}
	ask(`{"action":"ideas","model":"fixture-chat","prompt":"a gum tree"}`, 502)
	suggested := ask(`{"action":"suggest","model":"fixture-chat","prompt":`+strconv.Quote(`fixture:reply {"steps":[{"label":"Golden Hour","brief":"Warm low sun","request":"Light it with low golden sun."},{"label":"Empty"}]}`)+`}`, 200)
	if len(suggested.Steps) != 1 || suggested.Steps[0].Request != "Light it with low golden sun." {
		t.Fatalf("suggestions: %+v", suggested)
	}

	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Rain","brief":"Wet bark","request":"Add light rain."}],"motion":[{"approach":"action","label":"Leaves Fall","request":"A leaf drifts down and lands."}]}`)
	next := func(extra string, status int) draft {
		return ask(fmt.Sprintf(`{"action":"next-steps","model":"fixture-chat","mediaId":%d%s}`, item.ID, extra), status)
	}
	if both := next("", 200); len(both.Steps) != 1 || both.Steps[0].Label != "Add Rain" || len(both.Motion) != 1 || both.Motion[0].Request != "A leaf drifts down and lands." {
		t.Fatalf("next steps: %+v", both)
	}
	if edits := next(`,"mode":"edit"`, 200); len(edits.Steps) != 1 || edits.Motion != nil {
		t.Fatalf("edit next steps: %+v", edits)
	}
	next(`,"mode":"animate"`, 400)
	if _, err := f.db.DeleteMedia(t.Context(), 1, item.ID); err != nil {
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Rain","request":"Add light rain."}]}`)
	saved := fmt.Sprintf("/api/plugins/chat/next-steps/%d?mode=recreate", item.ID)

	events := stream(t, f, "")
	request(t, f, "GET", saved, "", nil, 202).Body.Close()
	var first struct{ Steps []struct{ Label string } }
	if err := json.Unmarshal(eventOf(t, events, "chat.next-steps").data, &first); err != nil {
		t.Fatal(err)
	}
	again := readJSON[struct{ Steps []struct{ Label string } }](t, request(t, f, "GET", saved, "", nil, 200))
	// An unjudged Dream result is hidden but keeps its menus; other hidden items have none.
	exec(t, f, "UPDATE media SET hidden=1, origin='dream' WHERE id=?", item.ID)
	request(t, f, "GET", saved, "", nil, 200).Body.Close()
	exec(t, f, "UPDATE media SET origin='composer' WHERE id=?", item.ID)
	request(t, f, "GET", saved, "", nil, 404).Body.Close()
	exec(t, f, "UPDATE media SET hidden=0 WHERE id=?", item.ID)
	if models := calls(); len(first.Steps) != 1 || !slices.Equal(models, []string{radiancefake.ChatModel}) || !reflect.DeepEqual(first, again) {
		t.Fatalf("next steps %+v then %+v asked %v, want the resident model once", first, again, models)
	}

	mu.Lock()
	chatState = "cold"
	mu.Unlock()
	request(t, f, "POST", "/api/plugins/chat/assistant", fmt.Sprintf(`{"action":"next-steps","model":"fixture-large","mediaId":%d,"mode":"edit"}`, item.ID), nil, 503).Body.Close()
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Add Rain","request":"Add light rain."}]}`)
	refresh := fmt.Sprintf(`{"action":"next-steps","mediaId":%d,"mode":"edit"}`, item.ID)
	request(t, f, "POST", "/api/plugins/chat/assistant", refresh, nil, 200).Body.Close()
	request(t, f, "POST", "/api/plugins/chat/assistant", refresh, nil, 200).Body.Close()
	mu.Lock()
	defer mu.Unlock()
	if len(instructions) != 2 || !strings.Contains(instructions[0], "This time lean toward: ") ||
		strings.Contains(instructions[0], "Already offered") ||
		!strings.Contains(instructions[1], "Already offered, so offer something else: Add Rain.") {
		t.Fatalf("instructions %q, want each to lean and the second to avoid Add Rain", instructions)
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: true}})
	item := generated(t, f, `fixture:reply {"steps":[{"label":"Bite","request":"Take a bite out of it."}]}`)
	if _, err := f.db.Describe(t.Context(), item.ID, "test", store.Description{Title: "Red Apple",
		Caption: "A small red apple on a white table.", Tags: []string{"red apple", "white table"}}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PATCH", "/api/plugins/taste/profile", `{"likes":{"text":"Cobbled lanes at dusk.","refs":[]}}`, nil, 200).Body.Close()
	writer := func(mode string) string {
		t.Helper()
		request(t, f, "POST", "/api/plugins/chat/assistant", fmt.Sprintf(`{"action":"next-steps","model":%q,"mediaId":%d,"mode":%q}`, radiancefake.ChatModel, item.ID, mode), nil, 200).Body.Close()
		mu.Lock()
		defer mu.Unlock()
		return system
	}
	for _, mode := range []string{"edit", "recreate"} {
		on := mode == "edit"
		if !on {
			request(t, f, "PATCH", "/api/plugins/taste/profile", `{"areas":["dream"]}`, nil, 200).Body.Close()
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
	f     fixture
	item  store.Media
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
	cloudServer := httptest.NewServer(gateway)
	t.Cleanup(cloudServer.Close)
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1,
			"chat": map[string]any{"url": cloudServer.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	}, func(s *plugin.Services) {
		s.Assistant.Model, s.Assistant.Fallback = "cloud/fixture-text", "fixture-large"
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
		draft := readJSON[struct{ Steps, Motion []struct{ Label string } }](t, request(t, f, "POST", "/api/plugins/chat/assistant", body, nil, status))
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
	statuses := []int{200, 200, 200, 400, 503}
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
			ideas = []string{`{"approach":"dialogue","label":"Cup Lifts","request":"She lifts the cup and says, \"Too hot.\""}`,
				`{"approach":"action","label":"Leap","request":"The dancer leaps across the wet stage."}`,
				`{"approach":"camera","label":"Push In","request":"The camera pushes in on the rain-streaked window."}`}
		}
		reply, _ := json.Marshal("<think>Four {ideas}.</think>```json\n{\"" + menu + "\":[" + strings.Join(ideas, ",") + "]}\n```")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, reply)
	})
	ask, local := c.ask, c.local
	four := []string{"Idea 0", "Idea 1", "Idea 2", "Idea 3"}
	if steps, motion := ask("edit", 200); !slices.Equal(steps, four) || motion != nil {
		t.Fatalf("edit next steps %v, motion %v, want four steps", steps, motion)
	}
	if steps, motion := ask("", 200); !slices.Equal(steps, four) || len(motion) != 3 {
		t.Fatalf("next steps %v, motion %v, want four steps and one motion idea per approach", steps, motion)
	}
	mu.Lock()
	menus := []string{}
	for _, call := range calls {
		if call.model != "cloud/fixture-text" || call.effort != "none" || call.tokens < 1 || call.tokens > 2000 {
			t.Errorf("asked the gateway %+v, want the cloud model with a short reply and no reasoning", call)
		}
		menus = append(menus, call.menu)
	}
	mu.Unlock()
	if slices.Sort(menus[1:]); !slices.Equal(menus, []string{"steps", "motion", "steps"}) {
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
	if len(calls) != 5 || !slices.Equal(local(), []string{radiancefake.ChatModel, radiancefake.ChatModel}) {
		t.Fatalf("asked the gateway %d times and Radiance %v, want 5 and the resident model twice", len(calls), local())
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
	saved := fmt.Sprintf("/api/plugins/chat/next-steps/%d?mode=edit", c.item.ID)
	events := stream(t, c.f, "")
	for range 2 {
		if pending := readJSON[struct{ Status string }](t, request(t, c.f, "GET", saved, "", nil, 202)); pending.Status != "writing" {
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
	if err := json.Unmarshal(eventOf(t, events, "chat.next-steps").data, &written); err != nil {
		t.Fatal(err)
	}
	if written.MediaID != c.item.ID || written.Mode != "edit" || len(written.Steps) != 1 || written.Steps[0].Label != "Add Snow" || written.Error != "" {
		t.Fatalf("next steps event: %+v", written)
	}
	if again := readJSON[struct{ Steps []struct{ Label string } }](t, request(t, c.f, "GET", saved, "", nil, 200)); !reflect.DeepEqual(again.Steps, written.Steps) {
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
	saved := fmt.Sprintf("/api/plugins/chat/next-steps/%d?mode=edit", c.item.ID)
	events := stream(t, c.f, "")
	request(t, c.f, "GET", saved, "", nil, 202).Body.Close()
	var written struct{ Error string }
	if err := json.Unmarshal(eventOf(t, events, "chat.next-steps").data, &written); err != nil {
		t.Fatal(err)
	}
	problem := readJSON[struct{ Error string }](t, request(t, c.f, "GET", saved, "", nil, 503))
	if !strings.HasPrefix(written.Error, "Not available yet") || problem.Error != written.Error || len(c.local()) != 0 {
		t.Fatalf("next steps event %+v then %+v after asking Radiance %v, want not available yet", written, problem, c.local())
	}
}
