package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// With no text model chosen, enhancing and a new chat use Studio's Text model, a cloud one included.
func TestTheTextDefaultIsTheAssistantModel(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var asked []string
	fake := radiancefake.New()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"cloud/fixture-text","architecture":{"output_modalities":["text"]}}]}`)
			return
		}
		var body map[string]json.RawMessage
		data, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(data, &body)
		var model string
		_ = json.Unmarshal(body["model"], &model)
		mu.Lock()
		asked = append(asked, model)
		mu.Unlock()
		body["model"], _ = json.Marshal(radiancefake.ChatModel)
		data, _ = json.Marshal(body)
		r.Body = io.NopCloser(bytes.NewReader(data))
		r.ContentLength = int64(len(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(gateway.Close)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	}, func(s *plugin.Services) { s.Assistant.Model = "cloud/fixture-text" })
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"improve:tidy"}}`, nil, 202).Body.Close()
	apitest.EventOf(t, events, "job.done")
	mu.Lock()
	enhanced := slices.Contains(asked, "cloud/fixture-text")
	mu.Unlock()
	if !enhanced {
		t.Fatalf("enhance should write with models.text, asked %v", asked)
	}
	created := apitest.ReadJSON[struct{ Model string }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"model":""}`, nil, 201))
	listed := apitest.ReadJSON[struct{ Default string }](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
	if created.Model != "cloud/fixture-text" || listed.Default != "cloud/fixture-text" {
		t.Fatalf("a chat nobody chose a model for should answer on models.text: %q, default %q", created.Model, listed.Default)
	}
}

func TestEnhanceRewritesThePromptWithItsStyleBeforeItRuns(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	events := apitest.Stream(t, f, "")
	// sent runs a job and returns its result, the job and the prompt Radiance received. The fake
	// writer replies with its system message, so the sent prompt shows the instruction.
	sent := func(prompt, enhance string) (items.Media, jobs.Job, string) {
		t.Helper()
		job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
			`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":`+strconv.Quote(prompt)+enhance+`}}`, nil, 202))
		apitest.EventOf(t, events, "job.done")
		done, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		item, err := f.DB.Items.Media(t.Context(), 1, done.ResultIDs[0])
		if err != nil {
			t.Fatal(err)
		}
		stored, err := f.DB.Jobs.JobRequest(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		received, _ := rec.sent("/v1/images/generations")
		var ran string
		_ = json.Unmarshal(received["prompt"], &ran)
		return item, stored, ran
	}

	if _, _, prompt := sent("fixture:system", `,"enhance":"off"`); prompt != "fixture:system" {
		t.Fatalf("off should send the prompt as written: %q", prompt)
	}
	item, done, prompt := sent("fixture:system", `,"enhance":"improve:tidy"`)
	if !strings.Contains(prompt, "Clean up spelling, grammar") || item.Prompt != "fixture:system" || done.Enhance != "improve:tidy" ||
		apitest.RequestOf(t, f, done.ID)["enhance"] != nil {
		t.Fatalf("tidy should send the rewrite and keep the typed prompt and its style: %q %q %q", prompt, item.Prompt, done.Enhance)
	}
	if !strings.Contains(item.Settings.Sent, "Clean up spelling, grammar") {
		t.Fatalf("the result should keep the prompt it was sent: %q", item.Settings.Sent)
	}
	item, _, _ = sent(`fixture:reply {"text":"a gum tree","negative":"blurry, watermark"}`, `,"enhance":"improve:tidy","negative":"blurry,, watermark"`)
	if item.Settings.Sent != "a gum tree" || item.Settings.SentNegative != "blurry, watermark" {
		t.Fatalf("a negative prompt should be enhanced with the prompt: %q %q", item.Settings.Sent, item.Settings.SentNegative)
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"change:relight"}}`, nil, 400).Body.Close()

	// A rewrite that fails fails the job, saying so, and never sends the prompt as typed.
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:cut a gum tree","enhance":"improve:tidy"}}`, nil, 202))
	if failed := apitest.ReadJSONBytes[jobs.Job](t, apitest.EventOf(t, events, "job.failed").Data); failed.ID != job.ID || !strings.Contains(failed.Error, "turn Enhance off") {
		t.Fatalf("a failed rewrite should fail the job with why: %+v", failed)
	}
	if received, _ := rec.sent("/v1/images/generations"); string(received["prompt"]) == `"fixture:cut a gum tree"` {
		t.Fatal("a failed rewrite should not send the prompt as typed")
	}
	// A text model that made way for another is asked once more, then the job says it was busy.
	job = apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:leave a gum tree","enhance":"improve:tidy"}}`, nil, 202))
	if failed := apitest.ReadJSONBytes[jobs.Job](t, apitest.EventOf(t, events, "job.failed").Data); failed.ID != job.ID || !strings.Contains(failed.Error, "is busy or not answering") {
		t.Fatalf("a rewrite cut short for another model should say so: %+v", failed)
	}

	if _, done, prompt := sent("fixture:system", ""); done.Enhance != settings.DefaultEnhance || !strings.Contains(prompt, "Resolve ambiguities") {
		t.Fatalf("an account that never chose should get the default level and add-ons: %q %q", done.Enhance, prompt)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"enhance":"off"}`, nil, 200).Body.Close()
	if _, _, prompt := sent("fixture:system", ""); prompt != "fixture:system" {
		t.Fatalf("an account that chose off should send its prompts as written: %q", prompt)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"enhance":"improve:creative"}`, nil, 200).Body.Close()
	if _, _, prompt := sent("fixture:system", ""); !strings.Contains(prompt, "Keep the requested subject, action, and any named style") {
		t.Fatalf("a run without its own choice should follow the account's default: %q", prompt)
	}
}

func TestEnhanceAddOnsJoinTheLevelInOneRewrite(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	err := records.Import(t.Context(), f.DB, []records.Entry{
		{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Data: []byte(`{"kind":"image","defaults":{"guidance_scale":4}}`)},
		{Kind: "guides", ID: "sdxl", Name: "SDXL", Data: []byte(`{"instruction":"Write tags.","negative":"watermark"}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	sent := func(prompt, enhance string) (string, string) {
		t.Helper()
		apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":`+strconv.Quote(prompt)+enhance+`}}`, nil, 202).Body.Close()
		if ev := apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "job.done" || ev.Kind == "job.failed" }); ev.Kind != "job.done" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		received, _ := rec.sent("/v1/images/generations")
		var ran, negative string
		_ = json.Unmarshal(received["prompt"], &ran)
		_ = json.Unmarshal(received["negative_prompt"], &negative)
		return ran, negative
	}

	prompt, negative := sent("fixture:system", `,"enhance":"improve:tidy","enhanceAddOns":["guides","improve:fix"]`)
	if !strings.Contains(prompt, "Then apply each style below") || !strings.Contains(prompt, "Clean up spelling") ||
		!strings.Contains(prompt, "Resolve ambiguities") || !strings.Contains(prompt, "Write tags.") || negative != "watermark" {
		t.Fatalf("a level and its add-ons should be one rewrite following the guide: %q %q", prompt, negative)
	}
	if prompt, negative = sent("fixture:system", `,"enhance":"improve:tidy","enhanceAddOns":[]`); strings.Contains(prompt, "Write tags.") || negative != "" {
		t.Fatalf("without Follow Guides the writer and the negative should leave the guide out: %q %q", prompt, negative)
	}
	if prompt, negative = sent("fixture:system", `,"enhance":"off","enhanceAddOns":["improve:fix"]`); !strings.Contains(prompt, "Change only what the styles below ask for") || strings.Contains(prompt, "Clean up spelling") {
		t.Fatalf("an add-on should write by itself with the level off: %q", prompt)
	}
	const typed = `fixture:reply {"text":"lowres"}`
	if prompt, negative = sent(typed, `,"enhance":"off","enhanceAddOns":["negative"]`); prompt != typed || negative != "lowres" {
		t.Fatalf("Negative Prompt alone should write a negative and keep the prompt as typed: %q %q", prompt, negative)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"enhance":"off","enhanceAddOns":[]}`, nil, 200).Body.Close()
	if prompt, negative = sent("a gum tree", ""); prompt != "a gum tree" || negative != "" {
		t.Fatalf("a run should follow the account's add-ons: %q %q", prompt, negative)
	}
}

// A motion prompt an assistant wrote runs as it is, whatever Enhance is set to; one typed or edited
// since, or in another model's form, is still enhanced.
func TestEnhanceLeavesAWrittenMotionPromptAlone(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	events := apitest.Stream(t, f, "")
	const words = `fixture:reply {"text":"a rewritten clip"}`
	const h3 = "integrated_multimodal_description: [Shot 1] " + words
	step := func(kind, prompt string) string {
		return `{"step":"` + kind + `","prompt":` + strconv.Quote(prompt) + `}`
	}
	for _, c := range []struct {
		name, prompt, rest string
		enhanced           bool
	}{
		{"typed", words, ``, true},
		{"written", words, `,"history":[` + step("written", words) + `]`, false},
		{"written, with a level left on", words, `,"enhance":"improve:creative","enhanceAddOns":["guides","negative","improve:fix"],"history":[` + step("written", words) + `]`, false},
		{"enhanced already", words, `,"history":[` + step("typed", "a boat") + `,` + step("enhanced", words) + `]`, false},
		{"edited since", words, `,"history":[` + step("written", "a boat sails") + `]`, true},
		{"written for another model", h3, `,"history":[` + step("written", h3) + `]`, true},
	} {
		apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"video","model":"`+radiancefake.VideoModel+`","request":{"prompt":`+strconv.Quote(c.prompt)+c.rest+`}}`, nil, 202).Body.Close()
		if ev := apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "job.done" || ev.Kind == "job.failed" }); ev.Kind != "job.done" {
			t.Fatalf("%s: job failed: %s", c.name, ev.Data)
		}
		received, _ := rec.sent("/v1/videos")
		var ran string
		_ = json.Unmarshal(received["prompt"], &ran)
		if (ran != c.prompt) != c.enhanced {
			t.Errorf("%s: enhanced %v, want %v: ran %q", c.name, ran != c.prompt, c.enhanced, ran)
		}
	}
}
