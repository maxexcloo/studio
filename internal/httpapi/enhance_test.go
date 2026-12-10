package httpapi_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestEnhanceRewritesThePromptWithItsStyleBeforeItRuns(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	events := stream(t, f, "")
	// The fake writer replies with its system message, so the sent prompt shows the instruction.
	sent := func(enhance string) (store.Media, store.Job) {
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
		return item, stored
	}
	prompt := func(item store.Media) string {
		var params struct{ Prompt string }
		_ = json.Unmarshal(item.Params, &params)
		return params.Prompt
	}

	if item, _ := sent(`,"enhance":"off"`); prompt(item) != "fixture:system" {
		t.Fatalf("off should send the prompt as written: %q", prompt(item))
	}
	item, done := sent(`,"enhance":"improve:tidy"`)
	if !strings.Contains(prompt(item), "Tidy. Fix spelling") || item.Prompt != "fixture:system" || done.Enhance != "improve:tidy" ||
		requestOf(t, f, done.ID)["enhance"] != nil {
		t.Fatalf("tidy should send the rewrite and keep the typed prompt and its style: %q %q %q", prompt(item), item.Prompt, done.Enhance)
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"change:relight"}}`, nil, 400).Body.Close()

	request(t, f, "PATCH", "/api/preferences", `{"enhance":"improve:creative"}`, nil, 200).Body.Close()
	if item, _ := sent(""); !strings.Contains(prompt(item), "Creative. Keep the request's subject") {
		t.Fatalf("a run without its own choice should follow the account's default: %q", prompt(item))
	}
}
