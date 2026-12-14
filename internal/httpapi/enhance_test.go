package httpapi_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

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
