package httpapi_test

import (
	"encoding/json"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestABatchShowsEveryPreviewAndProgressesTogether(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","n":3,"partial_images":2}}`, nil, 202).Body.Close()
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
		case "job.progress":
			progress = append(progress, data.Progress)
		}
		return ev.kind == "job.done"
	})
	// Radiance renders the three as one batch: each tile has its preview, and progress follows the
	// batch's preview steps (a third each), then its finished images.
	if len(previews) != 3 || !slices.Contains(progress, 33) || !slices.Contains(progress, 66) || !slices.IsSorted(progress) {
		t.Fatalf("previews %v, progress %v", previews, progress)
	}
}
