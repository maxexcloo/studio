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
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// A cloud job the provider's limit refuses runs on the local model instead, whoever started it; only
// what an agent starts (here MCP) counts against the day's limit and queues locally once it is used.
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
	f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1}},
		"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
	})
	localFallback(t, f, "grok-imagine-image", radiancefake.ImageModel)
	usage := func() int {
		return readJSON[struct{ Used int }](t, request(t, f, "GET", "/api/plugins/cloud/usage", "", nil, 200)).Used
	}
	ev := stream(t, f, "")
	body := `{"kind":"image","provider":"cloud","model":"grok-imagine-image","request":{"prompt":"A gum tree","seed":7,"aspect":"1:1"}}`
	own := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
	var moved store.Job
	if err := json.Unmarshal(eventOf(t, ev, "job.done").data, &moved); err != nil || moved.ID != own.ID ||
		moved.Model != radiancefake.ImageModel || moved.Fallback != "Switched to Fixture Image at the cloud limit" {
		t.Fatalf("a person's cloud job the provider's limit refused did not rerun locally: %+v %v", moved, err)
	}
	if used := usage(); used != 0 {
		t.Fatalf("a person's cloud jobs should not count against the daily limit: %d", used)
	}
	// Only a failed cloud video may be asked for again locally.
	request(t, f, "POST", fmt.Sprintf("/api/jobs/%d/local", own.ID), "", nil, 409).Body.Close()

	token := readJSON[struct{ Token string }](t, request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	generateCount := func(count int) []struct{ ID int64 } {
		t.Helper()
		reply := readJSON[struct{ Result toolReply }](t, request(t, f, "POST", "/mcp",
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
	var done store.Job
	if err := json.Unmarshal(eventOf(t, ev, "job.done").data, &done); err != nil || done.ID != refused ||
		done.Kind != "image" || done.Model != radiancefake.ImageModel || len(done.Results) != 1 {
		t.Fatalf("an agent's refused cloud job did not rerun locally: %+v %v", done, err)
	}
	item := readJSON[store.Media](t, request(t, f, "GET", fmt.Sprint("/api/media/", done.Results[0].ID), "", nil, 200))
	if timing := item.Timing; timing == nil || timing.QueuedAt != done.CreatedAt || timing.StartedAt == nil ||
		*timing.StartedAt < timing.QueuedAt || timing.FinishedAt != done.UpdatedAt || timing.FinishedAt < *timing.StartedAt {
		t.Fatalf("the result's generation timing is wrong: %+v for %+v", item.Timing, done)
	}
	if done.Fallback != "Switched to Fixture Image at the cloud limit" || item.Fallback != done.Fallback {
		t.Fatalf("fallback was not recorded: %+v %+v", item, done)
	}
	if used := usage(); used != 0 {
		t.Fatalf("the refused job's credit was not refunded: %d", used)
	}
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE cloud_usage SET count=1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	admitted, err := f.db.Job(t.Context(), 1, generate())
	if err != nil || admitted.Model != radiancefake.ImageModel || admitted.Fallback == "" {
		t.Fatalf("an agent's job past the daily limit should queue locally: %+v %v", admitted, err)
	}
	if own := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202)); own.Model != "grok-imagine-image" || own.Fallback != "" {
		t.Fatalf("a person's job past the daily limit should still run on the cloud: %+v", own)
	}
	// A cloud job makes one result, so a count makes that many jobs.
	if jobs := generateCount(3); len(jobs) != 3 {
		t.Fatalf("a count of 3 on a cloud model made %d jobs", len(jobs))
	}
}

// Once every Grok account has used most of its week, Dream's cloud work runs on the local fallback.
func TestDreamRunsLocallyWhileGrokCreditsAreHeld(t *testing.T) {
	t.Parallel()
	cliproxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v8/management/credentials":
			io.WriteString(w, `{"files":[{"provider":"xai","auth_index":"a"}]}`)
		case "/v8/management/requests/api-call":
			io.WriteString(w, `{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":92,\"currentPeriod\":{\"end\":\"2999-01-01T00:00:00Z\"}}}"}`)
		default:
			http.Error(w, "Grok should not run while held", http.StatusInternalServerError)
		}
	}))
	defer cliproxy.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": cliproxy.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 5,
			"grok-usage": map[string]any{"url": cliproxy.URL, "management-key-env": "STUDIO_TEST_CLIPROXY_MANAGEMENT"}}},
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel, "grok-imagine-image"}, "image-daily-limit": 1, "images": "cloud"}},
		"taste": {Enabled: true},
	})
	credits := readJSON[struct {
		Providers []struct {
			Label    string
			Used     float64
			ResetsAt string
		}
		Held bool
	}](t, request(t, f, "GET", "/api/plugins/cloud/text-credits", "", nil, 200))
	if len(credits.Providers) != 1 || credits.Providers[0].Label != "Grok" || credits.Providers[0].Used != 92 || !credits.Held {
		t.Fatalf("Cloud Credits should list Grok's weekly usage and the hold: %+v", credits)
	}
	events := stream(t, f, "")
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	cards := dreamCards(t, f)
	if len(cards) != 1 || len(cards[0].Jobs) != 1 || cards[0].Jobs[0].Model != radiancefake.ImageModel || len(cards[0].Jobs[0].Media) != 1 {
		t.Fatalf("held cloud work did not run locally: %+v", cards)
	}
	item := readJSON[store.Media](t, request(t, f, "GET", fmt.Sprint("/api/media/", cards[0].Jobs[0].Media[0].ID), "", nil, 200))
	if item.Fallback != "Switched to Fixture Image at the cloud limit" {
		t.Fatalf("the hold was not recorded: %q", item.Fallback)
	}
	if usage := readJSON[struct{ Used int }](t, request(t, f, "GET", "/api/plugins/cloud/usage", "", nil, 200)); usage.Used != 0 {
		t.Fatalf("held work should not use the daily limit: %+v", usage)
	}
}

// A cloud edit falls back with its picture only to a local model that edits: the one its Library
// record names, else the closest that does, whether refused while running or past the limit at
// admission.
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
		f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
			"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1}},
			"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
		})
		localFallback(t, f, "grok-imagine-image-2.0", tc.model)
		ev := stream(t, f, "")
		picture := madeImage(t, f, ev)
		token := readJSON[struct{ Token string }](t, request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
		headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
			"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
		edit := func(prompt string) toolReply {
			t.Helper()
			return readJSON[struct{ Result toolReply }](t, request(t, f, "POST", "/mcp",
				fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompt":%q,"models":["grok-imagine-image-2.0"],"references":[%d],"count":1}}}`, prompt, picture),
				headers, 200)).Result
		}
		if reply := edit("make it autumn"); reply.IsError {
			t.Fatalf("edit was not queued: %+v", reply)
		}
		named := func(model string) bool { return tc.edits == (model == tc.model) && model != "grok-imagine-image-2.0" }
		var done store.Job
		if err := json.Unmarshal(eventOf(t, ev, "job.done").data, &done); err != nil || !named(done.Model) ||
			!slices.Equal(referencesOf(t, f, done.ID), []store.Reference{{ID: picture, Role: "reference"}}) || edits.Load() != 1 {
			t.Fatalf("a refused edit should rerun on a local model that edits, with its picture: %+v %v", done, err)
		}
		if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(t.Context(), "UPDATE cloud_usage SET count=1")
			return err
		}); err != nil {
			t.Fatal(err)
		}
		reply := edit("make it winter")
		var out struct{ Jobs []struct{ ID int64 } }
		if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &out) != nil || len(out.Jobs) != 1 {
			t.Fatalf("edit past the limit was not queued: %+v", reply)
		}
		admitted, err := f.db.Job(t.Context(), 1, out.Jobs[0].ID)
		if err != nil || !named(admitted.Model) || len(referencesOf(t, f, admitted.ID)) != 1 {
			t.Fatalf("an edit past the limit should queue locally with its picture: %+v %v", admitted, err)
		}
	}
}

// A cloud job the provider's moderation refuses runs on a local model without asking, whoever
// started it: the account's own default, else the closest working model that takes the job.
func TestCloudRefusalRunsLocallyForEveryOrigin(t *testing.T) {
	t.Parallel()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"Rejected by content moderation."}`)
	}))
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := pluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 5}},
	})
	account, err := f.db.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	ev := stream(t, f, "")
	picture := madeImage(t, f, ev)
	refused := func(origin string, references []store.Reference) store.Job {
		t.Helper()
		job, err := f.queue.Admit(t.Context(), account, store.Job{Kind: "image", Provider: store.ProviderCloud, Model: "grok-imagine-image-2.0",
			Request: json.RawMessage(`{"prompt":"A gum tree","size":"64x64"}`), References: references, Origin: origin, AccountID: 1})
		if err != nil {
			t.Fatal(err)
		}
		var done store.Job
		if err := json.Unmarshal(eventOf(t, ev, "job.done").data, &done); err != nil || done.ID != job.ID || done.Provider != store.ProviderRadiance ||
			!strings.HasSuffix(done.Fallback, " after a refusal") || len(done.Results) != 1 {
			t.Fatalf("a refused %q job did not rerun locally: %+v %v", origin, done, err)
		}
		return done
	}
	request(t, f, "PATCH", "/api/preferences", `{"imageModel":"`+radiancefake.InpaintModel+`"}`, nil, 200).Body.Close()
	for _, origin := range []string{"", "chat", "dream", "mcp"} {
		if done := refused(origin, nil); done.Model != radiancefake.InpaintModel {
			t.Fatalf("a refused %q job should run on the account's own default: %+v", origin, done)
		}
	}
	if used := readJSON[struct{ Used int }](t, request(t, f, "GET", "/api/plugins/cloud/usage", "", nil, 200)).Used; used != 0 {
		t.Fatalf("refused jobs were not refunded: %d", used)
	}
	// A comparison's side keeps its model, so it fails rather than compare another's results.
	side, err := f.queue.Admit(t.Context(), account, store.Job{Kind: "image", Provider: store.ProviderCloud, Model: "grok-imagine-image-2.0",
		Request: json.RawMessage(`{"prompt":"A gum tree","size":"64x64"}`), Origin: "compare", AccountID: 1})
	if err != nil {
		t.Fatal(err)
	}
	var failed store.Job
	if err := json.Unmarshal(eventOf(t, ev, "job.failed").data, &failed); err != nil || failed.ID != side.ID || failed.Provider != store.ProviderCloud {
		t.Fatalf("a refused comparison side should fail on its own model: %+v %v", failed, err)
	}
	// A default that doesn't edit leaves an item's edit to the closest model that does.
	request(t, f, "PATCH", "/api/preferences", `{"imageModel":"`+radiancefake.ColdModel+`"}`, nil, 200).Body.Close()
	references := []store.Reference{{ID: picture, Role: "reference"}}
	if done := refused("", references); done.Model == radiancefake.ColdModel || !slices.Equal(referencesOf(t, f, done.ID), references) {
		t.Fatalf("a refused edit should run on a local model that edits, with its picture: %+v", done)
	}
}

// localFallback names the local model a cloud model's Library record moves its work to.
func localFallback(t *testing.T, f fixture, cloudModel, local string) {
	t.Helper()
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'models',?,'','',json_object('kind','image','fallback',?),0,1)`, cloudModel, local)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
