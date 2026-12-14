package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// With no text model chosen, enhancing and a new chat use assistant.model, a cloud one included.
func TestTheTextDefaultIsTheAssistantModel(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var asked []string
	fake := radiancefake.New()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"cloud/fixture-text"}]}`)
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1,
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	}, func(s *plugin.Services) { s.Assistant.Model = "cloud/fixture-text" })
	events := stream(t, f, "")

	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"improve:tidy"}}`, nil, 202).Body.Close()
	eventOf(t, events, "job.done")
	mu.Lock()
	enhanced := slices.Contains(asked, "cloud/fixture-text")
	mu.Unlock()
	if !enhanced {
		t.Fatalf("enhance should write with assistant.model, asked %v", asked)
	}
	created := readJSON[struct{ Model string }](t, request(t, f, "POST", "/api/plugins/chat/conversations", `{"model":""}`, nil, 201))
	listed := readJSON[struct{ Default string }](t, request(t, f, "GET", "/api/plugins/chat/models", "", nil, 200))
	if created.Model != "cloud/fixture-text" || listed.Default != "cloud/fixture-text" {
		t.Fatalf("a chat nobody chose a model for should answer on assistant.model: %q, default %q", created.Model, listed.Default)
	}
}

func TestEnhanceRewritesThePromptWithItsStyleBeforeItRuns(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	events := stream(t, f, "")
	// sent runs a job and returns its result, the job and the prompt Radiance received. The fake
	// writer replies with its system message, so the sent prompt shows the instruction.
	sent := func(enhance string) (store.Media, store.Job, string) {
		t.Helper()
		job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs",
			`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:system"`+enhance+`}}`, nil, 202))
		eventOf(t, events, "job.done")
		done, err := f.db.Job(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		item, err := f.db.Media(t.Context(), 1, done.ResultIDs[0])
		if err != nil {
			t.Fatal(err)
		}
		stored, err := f.db.JobRequest(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		received, _ := rec.sent("/v1/images/generations")
		var prompt string
		_ = json.Unmarshal(received["prompt"], &prompt)
		return item, stored, prompt
	}

	if _, _, prompt := sent(`,"enhance":"off"`); prompt != "fixture:system" {
		t.Fatalf("off should send the prompt as written: %q", prompt)
	}
	item, done, prompt := sent(`,"enhance":"improve:tidy"`)
	if !strings.Contains(prompt, "Tidy. Fix spelling") || item.Prompt != "fixture:system" || done.Enhance != "improve:tidy" ||
		requestOf(t, f, done.ID)["enhance"] != nil {
		t.Fatalf("tidy should send the rewrite and keep the typed prompt and its style: %q %q %q", prompt, item.Prompt, done.Enhance)
	}
	if !strings.Contains(item.Settings.Sent, "Tidy. Fix spelling") {
		t.Fatalf("the result should keep the prompt it was sent: %q", item.Settings.Sent)
	}
	item, _, _ = sent(`,"enhance":"improve:tidy","negative":"fixture:reply blurry, watermark"`)
	if item.Settings.Negative != "blurry, watermark" {
		t.Fatalf("a negative prompt should be enhanced at the same level: %q", item.Settings.Negative)
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"change:relight"}}`, nil, 400).Body.Close()

	// A rewrite that fails leaves the prompt as written rather than failing the job.
	job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:cut a gum tree","enhance":"improve:tidy"}}`, nil, 202))
	if done := readJSONBytes[store.Job](t, eventOf(t, events, "job.done").data); done.ID != job.ID {
		t.Fatalf("a failed rewrite should still run the job: %+v", done)
	}
	if received, _ := rec.sent("/v1/images/generations"); string(received["prompt"]) != `"fixture:cut a gum tree"` {
		t.Fatalf("a failed rewrite should send the prompt as written: %s", received["prompt"])
	}

	// A model without its own guide follows its family's.
	family := json.RawMessage(`{"kind":"image","family":"fixture"}`)
	if err := library.Import(t.Context(), f.db, []library.Entry{
		{Kind: "models", ID: radiancefake.ImageModel, Name: "Image", Data: family},
		{Kind: "models", ID: radiancefake.InpaintModel, Name: "Inpaint", Data: family},
		{Kind: "guides", ID: "family-guide", Name: "Family", Data: json.RawMessage(`{"instruction":"Lead with the subject, then the light."}`)},
		{Kind: "guide-bindings", ID: "family-binding", Data: json.RawMessage(`{"guide":"family-guide","model":"` + radiancefake.InpaintModel + `"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PATCH", "/api/preferences", `{"enhance":"improve:creative"}`, nil, 200).Body.Close()
	if _, _, prompt := sent(""); !strings.Contains(prompt, "Creative. Keep the request's subject") || !strings.Contains(prompt, "Lead with the subject, then the light.") {
		t.Fatalf("a run without its own choice should follow the account's default and its family's guide: %q", prompt)
	}
}
