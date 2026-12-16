package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestABatchShowsEveryPreviewAndProgressesTogether(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","count":3}}`, nil, 202).Body.Close()
	previews := map[int]bool{}
	var progress []int
	until(t, events, func(ev event) bool {
		var data struct{ Index, Progress int }
		_ = json.Unmarshal(ev.data, &data)
		switch ev.kind {
		case "job.failed":
			t.Fatalf("job failed: %s", ev.data)
		case "job.partial":
			previews[data.Index] = true
		case "job.progress", "job.step":
			progress = append(progress, data.Progress)
		}
		return ev.kind == "job.done"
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
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	// The fake's card makes at most 16 a request and refuses more, so the run must split; three
	// batches show it without the time every image's ThumbHash takes for the largest run.
	const count = 2*16 + 1
	run := `{"kind":"image","model":%q,"request":{"prompt":"a gum tree","count":%d}}`
	job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(run, radiancefake.ImageModel, count), nil, 202))
	until(t, events, func(ev event) bool {
		if ev.kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.data)
		}
		return ev.kind == "job.done"
	})
	done, err := f.db.Job(t.Context(), 1, job.ID)
	if err != nil || len(done.Results) != count {
		t.Fatalf("one job should keep all %d results: %d, %v", count, len(done.Results), err)
	}
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(run, radiancefake.ImageModel, store.MaxImageCount+1), nil, 400).Body.Close()
}
