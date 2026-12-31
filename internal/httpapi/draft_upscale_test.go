package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestDraftThenUpscaleUpscalesWhatTheDraftMade(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","upscaleAfter":true}}`, nil, 202).Body.Close()
	draft := apitest.DoneResult(t, events)
	var job jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &job); err != nil || job.Kind != "upscale" || job.ParentID == nil || *job.ParentID != draft {
		t.Fatalf("the draft's upscale: %+v %v", job, err)
	}
	original, err := f.DB.Items.Media(t.Context(), 1, draft)
	if err != nil || original.UpscaleID == nil || *original.UpscaleID != job.Results[0].ID {
		t.Fatalf("the draft does not hold its upscale: %+v %v", original, err)
	}
	upscaled, err := f.DB.Items.Media(t.Context(), 1, job.Results[0].ID)
	if err != nil || upscaled.Width != 2*original.Width || fmt.Sprint(upscaled.Hidden) != "true" {
		t.Fatalf("a 2x copy: %+v %v", upscaled, err)
	}
}

func TestDraftThenUpscaleUsesTheChosenModelAndSize(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","upscaleAfter":true,"upscaleModel":"`+
		radiancefake.VideoRestorationModel+`","upscaleSize":"4x"}}`, nil, 202).Body.Close()
	draft := apitest.DoneResult(t, events)
	var job jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &job); err != nil || job.Kind != "upscale" || job.Model != radiancefake.VideoRestorationModel {
		t.Fatalf("the draft's upscale: %+v %v", job, err)
	}
	original, err := f.DB.Items.Media(t.Context(), 1, draft)
	if err != nil {
		t.Fatal(err)
	}
	upscaled, err := f.DB.Items.Media(t.Context(), 1, job.Results[0].ID)
	if err != nil || upscaled.Width != 4*original.Width {
		t.Fatalf("a 4x copy: %+v %v", upscaled, err)
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","upscaleAfter":true,"upscaleSize":"3x"}}`, nil, 400).Body.Close()
}
