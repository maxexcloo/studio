package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A job sent with Enhance off stays so when it runs again or moves to a local model, whatever the
// account's default, and keeps the title its results were given.
func TestRunningAgainKeepsEnhanceOffAndTheTitle(t *testing.T) {
	t.Parallel()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat":  {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
	})
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"enhance":"improve:tidy","enhanceAddOns":["negative"]}`, nil, 200).Body.Close()
	account, err := f.DB.Accounts.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	ev := apitest.Stream(t, f, "")
	admit := func(job jobs.Job) jobs.Job {
		t.Helper()
		job.Enhance, job.EnhanceAddOns, job.ResultTitle = "off", []string{}, "Named"
		job, err := f.Queue.Admit(t.Context(), account, job)
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	check := func(what string, id int64) {
		t.Helper()
		job, err := f.DB.Jobs.JobRequest(t.Context(), 1, id)
		if err != nil || job.Enhance != "" || job.EnhanceAddOns == nil || len(job.EnhanceAddOns) != 0 || job.ResultTitle != "Named" {
			t.Errorf("%s: enhance %q with %q, title %q: %v", what, job.Enhance, job.EnhanceAddOns, job.ResultTitle, err)
		}
	}
	again := func(path string, id int64) int64 {
		t.Helper()
		apitest.EventOf(t, ev, "job.failed")
		return apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/jobs/%d/%s", id, path), "", nil, 202)).ID
	}

	failed := admit(jobs.Job{Kind: "image", Model: radiancefake.ImageModel, Request: json.RawMessage(`{"prompt":"fixture:fail"}`)})
	check("retried", again("retry", failed.ID))
	apitest.EventOf(t, ev, "job.failed")

	moved := admit(jobs.Job{Kind: "image", Provider: provenance.ProviderCloud, Model: "grok-imagine-image", Request: json.RawMessage(`{"prompt":"A gum tree"}`)})
	apitest.EventOf(t, ev, "job.done")
	check("moved at the cloud's limit", moved.ID)

	video := admit(jobs.Job{Kind: "video", Provider: provenance.ProviderCloud, Model: "grok-imagine-video-1.5", Request: json.RawMessage(`{"prompt":"A gum tree"}`)})
	check("run locally", again("local", video.ID))
}
