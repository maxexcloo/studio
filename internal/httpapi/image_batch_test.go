package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestABatchShowsEveryPreviewAndProgressesTogether(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","count":3}}`, nil, 202).Body.Close()
	previews := map[int]bool{}
	var progress []int
	apitest.Until(t, events, func(ev apitest.Event) bool {
		var data struct{ Index, Progress int }
		_ = json.Unmarshal(ev.Data, &data)
		switch ev.Kind {
		case "job.failed":
			t.Fatalf("job failed: %s", ev.Data)
		case "job.partial":
			previews[data.Index] = true
		case "job.progress", "job.step":
			progress = append(progress, data.Progress)
		}
		return ev.Kind == "job.done"
	})
	// Radiance renders the three as one batch: each tile has its preview, and progress follows the
	// batch's preview steps (a quarter each), the fake's too quick for more than the first to show.
	if len(previews) != 3 || !slices.Contains(progress, 25) || !slices.IsSorted(progress) {
		t.Fatalf("previews %v, progress %v", previews, progress)
	}
}

func TestARunBeyondTheCardsBatchSplitsAsOneJob(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	// The fake's card makes at most 16 a request and refuses more, so the run must split; three
	// batches show it without the time every image's ThumbHash takes for the largest run.
	const count = 2*16 + 1
	run := `{"kind":"image","model":%q,"request":{"prompt":"a gum tree","count":%d}}`
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(run, radiancefake.ImageModel, count), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done"
	})
	done, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
	if err != nil || len(done.Results) != count {
		t.Fatalf("one job should keep all %d results: %d, %v", count, len(done.Results), err)
	}
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(run, radiancefake.ImageModel, settings.MaxImageCount+1), nil, 400).Body.Close()
}

func TestEachItemOfARunTakesItsOwnWildcards(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	submit := func(kind, model, request string) jobs.Job {
		t.Helper()
		return apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":%q,"model":%q,"request":%s}`, kind, model, request), nil, 202))
	}
	first := submit("image", radiancefake.ImageModel, `{"prompt":"a {red|blue|gold} gum tree","count":3,"seed":7}`)
	var got []string
	for range 3 {
		item, err := f.DB.Items.Media(t.Context(), 1, apitest.DoneResult(t, events))
		if err != nil || item.Settings.Seed == nil || item.SetID == nil || first.SetID == nil || *item.SetID != *first.SetID {
			t.Fatalf("the run's item: %+v %v", item, err)
		}
		got = append(got, item.Prompt)
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"a blue gum tree", "a gold gum tree", "a red gum tree"}) {
		t.Fatalf("the items' prompts: %q", got)
	}
	var seeds []string
	for id := first.ID; id < first.ID+3; id++ {
		seeds = append(seeds, string(apitest.RequestOf(t, f, id)["seed"]))
	}
	if !slices.Equal(seeds, []string{"7", "8", "9"}) {
		t.Fatalf("the items' seeds: %q", seeds)
	}
	if again := submit("image", radiancefake.ImageModel, `{"prompt":"a {red|blue|gold} gum tree","count":3,"seed":7}`); again.Prompt != first.Prompt {
		t.Fatalf("one seed made %q, then %q", first.Prompt, again.Prompt)
	}
	if clip := submit("video", radiancefake.VideoModel, `{"prompt":"{a gum tree|a gum tree}"}`); clip.Prompt != "a gum tree" {
		t.Fatalf("the video's prompt: %q", clip.Prompt)
	}
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"{a|b}","count":%d}}`, radiancefake.ImageModel, settings.MaxImageCount+1), nil, 400).Body.Close()
}
