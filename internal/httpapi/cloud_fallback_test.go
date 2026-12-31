package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A cloud job the provider's limit refuses runs on the local model instead, whoever started it.
func TestCloudFallsBackToLocalModelAtALimit(t *testing.T) {
	t.Parallel()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/images/generations" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusTooManyRequests)
		io.WriteString(w, `{"error":"usage limit reached"}`)
	}))
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
		"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
	})
	localFallback(t, f, "grok-imagine-image", radiancefake.ImageModel)
	ev := apitest.Stream(t, f, "")
	body := `{"kind":"image","provider":"cloud","model":"grok-imagine-image","request":{"prompt":"A gum tree","seed":7,"aspect":"1:1"}}`
	own := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202))
	var moved jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, ev, "job.done").Data, &moved); err != nil || moved.ID != own.ID ||
		moved.Model != radiancefake.ImageModel || moved.Fallback != "Switched from Grok Imagine Image at the cloud limit" {
		t.Fatalf("a person's cloud job the provider's limit refused did not rerun locally: %+v %v", moved, err)
	}
	// Only a failed cloud video may be asked for again locally.
	apitest.Request(t, f, "POST", fmt.Sprintf("/api/jobs/%d/local", own.ID), "", nil, 409).Body.Close()

	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	generateCount := func(count int) []struct{ ID int64 } {
		t.Helper()
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompt":"a gum tree","models":["grok-imagine-image"],"aspect":"1:1","count":%d}}}`, count),
			headers, 200)).Result
		var out struct{ Jobs []struct{ ID int64 } }
		if reply.IsError || len(reply.Content) == 0 || json.Unmarshal([]byte(reply.Content[0].Text), &out) != nil {
			t.Fatalf("generate failed: %+v", reply)
		}
		return out.Jobs
	}
	generate := func() int64 {
		t.Helper()
		jobs := generateCount(1)
		if len(jobs) != 1 {
			t.Fatalf("generate made %d jobs", len(jobs))
		}
		return jobs[0].ID
	}
	refused := generate()
	var done jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, ev, "job.done").Data, &done); err != nil || done.ID != refused ||
		done.Kind != "image" || done.Model != radiancefake.ImageModel || len(done.Results) != 1 {
		t.Fatalf("an agent's refused cloud job did not rerun locally: %+v %v", done, err)
	}
	item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", done.Results[0].ID), "", nil, 200))
	if timing := item.Timing; timing == nil || timing.QueuedAt != done.CreatedAt || timing.StartedAt == nil ||
		*timing.StartedAt < timing.QueuedAt || timing.FinishedAt != done.UpdatedAt || timing.FinishedAt < *timing.StartedAt {
		t.Fatalf("the result's generation timing is wrong: %+v for %+v", item.Timing, done)
	}
	if done.Fallback != "Switched from Grok Imagine Image at the cloud limit" || item.Fallback != done.Fallback {
		t.Fatalf("fallback was not recorded: %+v %+v", item, done)
	}
	// A cloud job makes one result, so a count makes that many jobs.
	if jobs := generateCount(3); len(jobs) != 3 {
		t.Fatalf("a count of 3 on a cloud model made %d jobs", len(jobs))
	}
}

// A cloud edit falls back with its picture only to a local model that edits: the one its Library
// record names, else the closest that does.
func TestCloudEditFallsBackOnlyToAnEditModel(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		model string
		edits bool
	}{{radiancefake.ImageModel, true}, {radiancefake.ColdModel, false}} {
		gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusTooManyRequests)
			io.WriteString(w, `{"error":"usage limit reached"}`)
		}))
		defer gateway.Close()
		fake := radiancefake.New()
		var edits atomic.Int32
		local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/v1/images/edits" {
				edits.Add(1)
			}
			fake.ServeHTTP(w, r)
		}))
		defer local.Close()
		f := apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
			"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
			"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
		})
		localFallback(t, f, "grok-imagine-image-2.0", tc.model)
		ev := apitest.Stream(t, f, "")
		picture := apitest.MadeImage(t, f, ev)
		token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
		headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
			"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
		edit := func(prompt string) apitest.ToolReply {
			t.Helper()
			return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
				fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompt":%q,"models":["grok-imagine-image-2.0"],"references":[%d],"count":1}}}`, prompt, picture),
				headers, 200)).Result
		}
		if reply := edit("make it autumn"); reply.IsError {
			t.Fatalf("edit was not queued: %+v", reply)
		}
		named := func(model string) bool { return tc.edits == (model == tc.model) && model != "grok-imagine-image-2.0" }
		var done jobs.Job
		if err := json.Unmarshal(apitest.EventOf(t, ev, "job.done").Data, &done); err != nil || !named(done.Model) ||
			!slices.Equal(apitest.ReferencesOf(t, f, done.ID), []provenance.Reference{{ID: picture, Role: "reference"}}) || edits.Load() != 1 {
			t.Fatalf("a refused edit should rerun on a local model that edits, with its picture: %+v %v", done, err)
		}
	}
}

// A cloud job the provider's moderation refuses runs on a local model without asking, whoever
// started it: the account's own default, else the closest working model that takes the job.
func TestCloudRefusalRunsLocallyForEveryOrigin(t *testing.T) {
	t.Parallel()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"Rejected by content filter."}`)
	}))
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
	})
	account, err := f.DB.Accounts.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	ev := apitest.Stream(t, f, "")
	picture := apitest.MadeImage(t, f, ev)
	refused := func(origin string, references []provenance.Reference) jobs.Job {
		t.Helper()
		job, err := f.Queue.Admit(t.Context(), account, jobs.Job{Kind: "image", Provider: provenance.ProviderCloud, Model: "grok-imagine-image-2.0",
			Request: json.RawMessage(`{"prompt":"A gum tree","size":"64x64"}`), References: references, Origin: origin, AccountID: 1})
		if err != nil {
			t.Fatal(err)
		}
		var done jobs.Job
		if err := json.Unmarshal(apitest.EventOf(t, ev, "job.done").Data, &done); err != nil || done.ID != job.ID || done.Provider != provenance.ProviderRadiance ||
			!strings.HasSuffix(done.Fallback, " after a refusal") || len(done.Results) != 1 {
			t.Fatalf("a refused %q job did not rerun locally: %+v %v", origin, done, err)
		}
		return done
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"imageModel":"`+radiancefake.InpaintModel+`"}`, nil, 200).Body.Close()
	for _, origin := range []string{"", "chat", "dream", "mcp"} {
		if done := refused(origin, nil); done.Model != radiancefake.InpaintModel {
			t.Fatalf("a refused %q job should run on the account's own default: %+v", origin, done)
		}
	}
	// A comparison's side keeps its model, so it fails rather than compare another's results.
	side, err := f.Queue.Admit(t.Context(), account, jobs.Job{Kind: "image", Provider: provenance.ProviderCloud, Model: "grok-imagine-image-2.0",
		Request: json.RawMessage(`{"prompt":"A gum tree","size":"64x64"}`), Origin: "compare", AccountID: 1})
	if err != nil {
		t.Fatal(err)
	}
	var failed jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, ev, "job.failed").Data, &failed); err != nil || failed.ID != side.ID || failed.Provider != provenance.ProviderCloud {
		t.Fatalf("a refused comparison side should fail on its own model: %+v %v", failed, err)
	}
	// A default that doesn't edit leaves an item's edit to the closest model that does.
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"imageModel":"`+radiancefake.ColdModel+`"}`, nil, 200).Body.Close()
	references := []provenance.Reference{{ID: picture, Role: "reference"}}
	if done := refused("", references); done.Model == radiancefake.ColdModel || !slices.Equal(apitest.ReferencesOf(t, f, done.ID), references) {
		t.Fatalf("a refused edit should run on a local model that edits, with its picture: %+v", done)
	}
}

// localFallback names the local model a cloud model's Library record moves its work to.
func localFallback(t *testing.T, f apitest.Fixture, cloudModel, local string) {
	t.Helper()
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'models',?,'','',json_object('kind','image','fallback',?),0,1)`, cloudModel, local)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
