package httpapi_test

import (
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestATrailedJobsResultsListAsTheTrailsStep(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a blue apple"},"trail":"trail:t1"}`, nil, 202).Body.Close()
	made, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
	if err != nil || made.Origin != "composer" || made.OriginRef != "trail:t1" || made.SetID == nil {
		t.Fatalf("the trail's result: %+v %v", made, err)
	}
	sets := apitest.ReadJSON[struct {
		Items []struct {
			ID int64 `json:"id"`
		} `json:"items"`
	}](t, apitest.Request(t, f, "GET", "/api/sets?origin-ref=trail:t1", "", nil, 200))
	if len(sets.Items) != 1 || sets.Items[0].ID != *made.SetID {
		t.Fatalf("the trail's steps: %+v", sets.Items)
	}
	latest := apitest.ReadJSON[struct {
		Items []struct {
			OriginRef string `json:"originRef"`
		} `json:"items"`
	}](t, apitest.Request(t, f, "GET", "/api/media?origin-ref-prefix=trail:&limit=1", "", nil, 200))
	if len(latest.Items) != 1 || latest.Items[0].OriginRef != "trail:t1" {
		t.Fatalf("the latest trail: %+v", latest.Items)
	}
}

func TestATrailsRunIsOneStepOfItsOwnPrompts(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	var set int64
	for _, prompt := range []string{"a blue apple in snow", "a blue apple at dusk"} {
		apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"`+prompt+`"},"trail":"trail:t1","run":"vary:r1"}`, nil, 202).Body.Close()
		made, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
		if err != nil || made.OriginRef != "trail:t1" || made.Prompt != prompt || made.SetID == nil {
			t.Fatalf("the variation's result: %+v %v", made, err)
		}
		if set != 0 && *made.SetID != set {
			t.Fatalf("the variation joined set %d, not %d", *made.SetID, set)
		}
		set = *made.SetID
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a blue apple"},"run":"`+strings.Repeat("r", 65)+`"}`, nil, 400).Body.Close()
}

func TestATrailsRunTakesItsTitleAsItIsQueued(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	body := func(extra string) string {
		return `{"kind":"image","model":"` + radiancefake.ImageModel + `","request":{"prompt":"a blue apple"},"trail":"trail:t1",` + extra + `}`
	}

	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body(`"run":"step:r1","title":" Add wings "`), nil, 202))
	if job.SetID == nil {
		t.Fatalf("the job has no set yet: %+v", job)
	}
	// The result's own event carries the title, so a page that shows it needn't ask.
	var shown items.Media
	if err := json.Unmarshal(apitest.EventOf(t, events, "media.created").Data, &shown); err != nil || shown.SetTitle != "Add wings" {
		t.Fatalf("the titled step's event: %+v %v", shown, err)
	}
	made, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
	if err != nil || made.SetTitle != "Add wings" || made.SetID == nil || *made.SetID != *job.SetID {
		t.Fatalf("the titled step's result: %+v %v", made, err)
	}
	// A later job of the run leaves the title it has.
	apitest.Request(t, f, "POST", "/api/jobs", body(`"run":"step:r1","title":"Other"`), nil, 202).Body.Close()
	if made, err = f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events)); err != nil || made.SetTitle != "Add wings" {
		t.Fatalf("the run's second result: %+v %v", made, err)
	}
	apitest.Request(t, f, "POST", "/api/jobs", body(`"title":"Add wings"`), nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", body(`"run":"step:r2","title":"`+strings.Repeat("a", items.MaxTitle+1)+`"`), nil, 400).Body.Close()
}

// trailStep is a trail step's event.
type trailStep struct {
	Trail, Key, Prompt, Change, Error string
	Varied                            bool
	JobIDs                            []int64
}

// A change to a trail is written and queued after the request that asked for it is answered, and
// its set is titled as it is queued.
func TestATrailStepIsWrittenInTheBackground(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	const path = "/api/assistant/trail-step"
	body := func(trail, writer, model string, fields map[string]any) string {
		all := map[string]any{"trail": trail, "key": "k1", "model": writer, "basePrompt": "a blue apple",
			"job": map[string]any{"kind": "image", "model": model, "request": map[string]any{"prompt": "ignored", "count": 2}}}
		for key, value := range fields {
			all[key] = value
		}
		data, err := json.Marshal(all)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	events := apitest.Stream(t, f, "")
	ask := func(trail string, fields map[string]any) trailStep {
		t.Helper()
		answer := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", path, body(trail, radiancefake.ChatModel, radiancefake.ImageModel, fields), nil, 202))
		if answer["status"] != "writing" || answer["key"] != "k1" || answer["trail"] != trail {
			t.Fatalf("answer: %v", answer)
		}
		var out trailStep
		if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.trail-step").Data, &out); err != nil {
			t.Fatal(err)
		}
		if out.Trail != trail || out.Key != "k1" {
			t.Fatalf("event: %+v", out)
		}
		return out
	}
	// queued is the step's jobs' prompts, once each is in the trail's one set with the title.
	queued := func(step trailStep, title string) []string {
		t.Helper()
		var prompts []string
		var set int64
		for _, id := range step.JobIDs {
			job, err := f.DB.Jobs.Job(t.Context(), 1, id)
			if err != nil || job.OriginRef != step.Trail || job.SetID == nil || set != 0 && *job.SetID != set {
				t.Fatalf("the step's job: %+v %v", job, err)
			}
			set = *job.SetID
			prompts = append(prompts, job.Prompt)
		}
		for {
			found, err := f.DB.Listing.Sets(t.Context(), 1, listing.GalleryFilter{Set: set}, 0, 1)
			if err != nil {
				t.Fatal(err)
			}
			if len(found) == 1 {
				if found[0].Title != title {
					t.Fatalf("the step's set is titled %q, not %q", found[0].Title, title)
				}
				return prompts
			}
			apitest.EventOf(t, events, "media.created")
		}
	}

	change := `fixture:reply {"prompt":"a blue apple with wings","seed":7}`
	step := ask("trail:one", map[string]any{"change": change})
	if step.Error != "" || step.Varied || step.Prompt != "a blue apple with wings" || step.Change != change || len(step.JobIDs) != 1 {
		t.Fatalf("a change: %+v", step)
	}
	if prompts := queued(step, change); !slices.Equal(prompts, []string{step.Prompt}) {
		t.Fatalf("a change queued %q", prompts)
	}
	job, err := f.DB.Jobs.Job(t.Context(), 1, step.JobIDs[0])
	if err != nil || *job.RequestSummary.Count != 2 || job.RequestSummary.Seed == nil || *job.RequestSummary.Seed != "7" {
		t.Fatalf("the change's settings: %+v %v", job.RequestSummary, err)
	}
	// Each step keeps the path to its prompt, one that changes an earlier step's going on from there.
	led := func(step trailStep) []string {
		t.Helper()
		h, err := f.DB.Jobs.JobPromptHistory(t.Context(), 1, step.JobIDs[0])
		if err != nil {
			t.Fatal(err)
		}
		return stepsOf(h.Before().Shown(func(string) string { return "Writer" }))
	}
	if got := led(step); !slices.Equal(got, []string{"asked", "iterate|Writer|" + change}) {
		t.Fatalf("a change took %q", got)
	}
	further := `fixture:reply {"prompt":"a blue apple with wings at dusk"}`
	next := ask("trail:one", map[string]any{"change": further, "basePrompt": step.Prompt})
	if got := led(next); !slices.Equal(got, []string{"asked", "iterate|Writer|" + change, "iterate|Writer|" + further}) {
		t.Fatalf("a change to that took %q", got)
	}

	varied := ask("trail:two", map[string]any{"vary": true, "title": "Vary"})
	if varied.Error != "" || !varied.Varied || varied.Prompt != "a blue apple" || varied.Change != "Vary" || len(varied.JobIDs) != 4 {
		t.Fatalf("variations: %+v", varied)
	}
	if prompts := queued(varied, "Vary"); !slices.Equal(prompts, []string{"a blue apple in red", "a blue apple in blue", "a blue apple in green", "a blue apple in gold"}) {
		t.Fatalf("variations queued %q", prompts)
	}

	outfits := ask("trail:outfits", map[string]any{"change": `fixture:reply {"vary":true,"count":2,"ideas":["in red","in moss"]}`})
	if prompts := queued(outfits, outfits.Change); !outfits.Varied || !slices.Equal(prompts, []string{"a blue apple in red", "a blue apple in moss"}) {
		t.Fatalf("a change that asks to vary: %+v queued %q", outfits, prompts)
	}
	if got := led(outfits); len(got) != 3 || got[1] != "idea|Writer|No more ideas than needed could be used, so nothing was chosen" || !strings.HasPrefix(got[2], "varied|Writer|") {
		t.Fatalf("a variation took %q", got)
	}

	unusable := ask("trail:three", map[string]any{"change": "Add a long tail"})
	if unusable.Error != "The text model returned an unusable reply" || len(unusable.JobIDs) != 0 {
		t.Fatalf("an unusable reply: %+v", unusable)
	}

	for name, refused := range map[string]string{
		"a trail of another kind": body("set:one", radiancefake.ChatModel, radiancefake.ImageModel, map[string]any{"change": "x"}),
		"no change":               body("trail:one", radiancefake.ChatModel, radiancefake.ImageModel, nil),
		"no prompt":               body("trail:one", radiancefake.ChatModel, radiancefake.ImageModel, map[string]any{"change": "x", "basePrompt": " "}),
		"an unknown writer":       body("trail:one", "none", radiancefake.ImageModel, map[string]any{"change": "x"}),
		"a chat generation model": body("trail:one", radiancefake.ChatModel, radiancefake.ChatModel, map[string]any{"change": "x"}),
		"too many images": body("trail:one", radiancefake.ChatModel, radiancefake.ImageModel, map[string]any{"change": "x",
			"job": map[string]any{"kind": "image", "model": radiancefake.ImageModel, "request": map[string]any{"count": settings.MaxImageCount + 1}}}),
	} {
		t.Run(name, func(t *testing.T) { apitest.Request(t, f, "POST", path, refused, nil, 400).Body.Close() })
	}
}
