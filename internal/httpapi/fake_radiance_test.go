package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestStudioUsesFakeRadianceThroughNormalQueue(t *testing.T) {
	fakeFFmpeg(t)
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	defer f.stop()
	events := stream(t, f, "")
	for _, fixture := range []struct{ kind, model, mime string }{
		{"image", radiancefake.ImageModel, "image/png"},
		{"video", radiancefake.VideoModel, "video/mp4"},
	} {
		body := fmt.Sprintf(`{"kind":%q,"model":%q,"request":{"prompt":"Recorded fixture"}}`, fixture.kind, fixture.model)
		job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
		if fixture.kind == "image" {
			eventOf(t, events, "job.partial")
		}
		done := eventOf(t, events, "job.done")
		var result store.Job
		if err := json.Unmarshal(done.data, &result); err != nil || result.ID != job.ID || len(result.ResultIDs) != 1 {
			t.Fatalf("job result: %s %v", done.data, err)
		}
		response := request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", result.ResultIDs[0]), "", nil, 200)
		response.Body.Close()
		if response.Header.Get("Content-Type") != fixture.mime {
			t.Fatalf("media type: %v", response.Header)
		}
	}
}
