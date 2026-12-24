package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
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
	job := apitest.ReadJSON[store.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(run, radiancefake.ImageModel, count), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done"
	})
	done, err := f.DB.Job(t.Context(), 1, job.ID)
	if err != nil || len(done.Results) != count {
		t.Fatalf("one job should keep all %d results: %d, %v", count, len(done.Results), err)
	}
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(run, radiancefake.ImageModel, store.MaxImageCount+1), nil, 400).Body.Close()
}
