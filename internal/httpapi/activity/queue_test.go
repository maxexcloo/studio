package activity_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestQueueGroupsRetryHoldAndBulkMedia(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "PUT", "/api/admin/queue", `{"paused":true}`, nil, 200).Body.Close()
	state := apitest.ReadJSON[jobs.QueueState](t, apitest.Request(t, f, "GET", "/api/queue", "", nil, 200))
	if !state.Held || state.Paused {
		t.Fatalf("hold not reported apart from the account pause: %+v", state)
	}
	// The fixture refuses this prompt, so the job fails without making media.
	failing := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture:fail","guidance":3.5}}`, radiancefake.ImageModel), nil, 202))
	if failing.Status != "queued" || failing.GroupID != failing.ID {
		t.Fatalf("held job started or has no group: %+v", failing)
	}
	// Edit in Composer reads the settings the job's lists leave out.
	asked := apitest.ReadJSON[struct{ Settings provenance.Settings }](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", failing.ID, "/settings"), "", nil, 200))
	if asked.Settings.Guidance == nil || *asked.Settings.Guidance != 3.5 {
		t.Fatalf("job settings lost the guidance: %+v", asked.Settings)
	}
	group := fmt.Sprint("/api/queue/groups/", failing.GroupID)
	state = apitest.ReadJSON[jobs.QueueState](t, apitest.Request(t, f, "POST", group+"/pause", "", nil, 200))
	if len(state.HeldGroups) != 1 || state.HeldGroups[0] != failing.GroupID {
		t.Fatalf("group pause not reported: %+v", state)
	}
	apitest.Request(t, f, "POST", "/api/queue/groups/999999/pause", "", nil, 404).Body.Close()
	named := apitest.ReadJSON[apitest.Pages[jobs.Job]](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs?limit=1&group=", failing.GroupID), "", nil, 200))
	if len(named.Items) != 1 || named.Items[0].ID != failing.ID || named.Items[0].Prompt != "fixture:fail" {
		t.Fatalf("a held group's jobs could not be listed to name it: %+v", named)
	}
	if other := apitest.ReadJSON[apitest.Pages[jobs.Job]](t, apitest.Request(t, f, "GET", "/api/jobs?group=999999", "", nil, 200)); len(other.Items) != 0 {
		t.Fatalf("group filter leaked other jobs: %+v", other)
	}
	apitest.Request(t, f, "GET", "/api/jobs?group=none", "", nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/queue", `{"paused":false}`, nil, 200).Body.Close()
	if job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", failing.ID), "", nil, 200)); job.Status != "queued" {
		t.Fatalf("paused group ran when the hold lifted: %+v", job)
	}
	apitest.Request(t, f, "POST", group+"/resume", "", nil, 200).Body.Close()
	apitest.EventOf(t, events, "job.failed")

	failed := apitest.ReadJSON[apitest.Pages[jobs.Job]](t, apitest.Request(t, f, "GET", "/api/jobs?status=failed", "", nil, 200))
	if len(failed.Items) != 1 || failed.Items[0].ID != failing.ID {
		t.Fatalf("failed filter wrong: %+v", failed)
	}
	apitest.Request(t, f, "GET", "/api/jobs?status=broken", "", nil, 400).Body.Close()
	outcomes := apitest.ReadJSON[[]queue.RetryOutcome](t, apitest.Request(t, f, "POST", "/api/queue/retry-failed", "", nil, 202))
	if len(outcomes) != 1 || outcomes[0].Job == nil || outcomes[0].Job.GroupID != failing.GroupID {
		t.Fatalf("retry outcomes wrong: %+v", outcomes)
	}
	// Another job's failure event can arrive first, so each retry waits for its own.
	failedRetry := func(id int64) {
		t.Helper()
		apitest.Until(t, events, func(e apitest.Event) bool {
			return e.Kind == "job.failed" && apitest.ReadJSONBytes[jobs.Job](t, e.Data).ID == id
		})
	}
	failedRetry(outcomes[0].Job.ID)
	failed = apitest.ReadJSON[apitest.Pages[jobs.Job]](t, apitest.Request(t, f, "GET", "/api/jobs?status=failed", "", nil, 200))
	if len(failed.Items) != 1 || failed.Items[0].ID != outcomes[0].Job.ID {
		t.Fatalf("retried original still listed: %+v", failed)
	}
	outcomes = apitest.ReadJSON[[]queue.RetryOutcome](t, apitest.Request(t, f, "POST", group+"/retry-failed", "", nil, 202))
	if len(outcomes) != 1 || outcomes[0].Job == nil {
		t.Fatalf("group retry wrong: %+v", outcomes)
	}
	failedRetry(outcomes[0].Job.ID)
	cleared := apitest.ReadJSON[map[string]int64](t, apitest.Request(t, f, "DELETE", group+"/failed", "", nil, 200))
	if cleared["cleared"] != 1 {
		t.Fatalf("group clear wrong: %+v", cleared)
	}
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	waiting := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"a wattle"}}`, radiancefake.ImageModel), nil, 202))
	stopped := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", "/api/queue/cancel", "", nil, 200))
	if len(stopped) != 1 || stopped[0].ID != waiting.ID || stopped[0].Status != "cancelled" {
		t.Fatalf("bulk cancel wrong: %+v", stopped)
	}

	var listed []items.Media
	for _, kind := range []string{"image", "video"} {
		item, err := f.Files.Ingest(t.Context(), "fixture-"+kind, media.Input{Record: items.Media{AccountID: 1, Kind: kind, MIME: kind + "/fixture"},
			Body: io.NopCloser(strings.NewReader("fixture media"))})
		if err != nil {
			t.Fatal(err)
		}
		listed = append(listed, item)
	}
	ids := fmt.Sprintf(`[%d,%d]`, listed[0].ID, listed[1].ID)
	type result struct {
		ID    int64
		Error string
		Was   string
	}
	liked := apitest.ReadJSON[[]result](t, apitest.Request(t, f, "POST", "/api/media/bulk", `{"action":"hide","ids":`+ids+`}`, nil, 200))
	if len(liked) != 2 || liked[0].Error != "" || liked[1].Error != "" {
		t.Fatalf("bulk hide failed: %+v", liked)
	}
	if item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", listed[1].ID), "", nil, 200)); item.Verdict != "hide" {
		t.Fatalf("verdict not saved: %+v", item)
	}
	// A gallery query selects every match up to upTo, less those excepted, past the IDs a request may name.
	starred := apitest.ReadJSON[[]result](t, apitest.Request(t, f, "POST", "/api/media/bulk", `{"action":"star","query":"kind=video&verdict=hide"}`, nil, 200))
	if len(starred) != 1 || starred[0].ID != listed[1].ID || starred[0].Error != "" || starred[0].Was != "hide" {
		t.Fatalf("bulk by query wrong: %+v", starred)
	}
	apitest.Request(t, f, "POST", "/api/media/bulk", fmt.Sprintf(`{"action":"star","query":"kind=video&verdict=star","upTo":%d}`, listed[1].ID-1), nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/media/bulk", fmt.Sprintf(`{"action":"star","query":"kind=video&verdict=star","except":[%d]}`, listed[1].ID), nil, 400).Body.Close()
	if refusal := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, f, "GET", "/api/media/abc", "", nil, 400)); refusal.Error != "Invalid media ID" {
		t.Fatalf("invalid media ID refused with %q", refusal.Error)
	}
	refs := apitest.ReadJSON[[]result](t, apitest.Request(t, f, "POST", "/api/media/bulk", `{"action":"reference","ids":`+ids+`}`, nil, 200))
	if refs[0].Error != "" || refs[1].Error == "" {
		t.Fatalf("bulk reference should take only the image: %+v", refs)
	}
	if saved := apitest.References(t, f); !slices.Equal(saved, []int64{listed[0].ID}) {
		t.Fatalf("references wrong: %v", saved)
	}
	apitest.Request(t, f, "POST", "/api/reference-assets/from-gallery", fmt.Sprintf(`{"mediaId":%d}`, listed[1].ID), nil, 422).Body.Close()
	apitest.Request(t, f, "POST", "/api/reference-assets/from-gallery", `{"mediaId":999999}`, nil, 404).Body.Close()

	type row struct {
		ID                                        string
		State                                     string
		Models, Resident, Failed, Queued, Running int
	}
	rows := apitest.ReadJSON[[]row](t, apitest.Request(t, f, "GET", "/api/services/status", "", nil, 200))
	if rows[0].ID != "images" || rows[0].State != "ready" || rows[0].Resident != 3 || rows[3].State != "disabled" {
		t.Fatalf("service rows wrong: %+v", rows)
	}
}

// An administrator stops, retries and clears another account's work from one list.
func TestAdminActsOnAnyAccountsJobs(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	apitest.Request(t, f, "PUT", "/api/admin/queue", `{"paused":true}`, nil, 200).Body.Close()
	other, err := f.DB.Accounts.SignIn(t.Context(), "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
		VALUES (?,'image',?,'{"prompt":"a gum tree"}','queued',0,0)`, other.ID, radiancefake.ImageModel)
	act := func(action string, listed []jobs.AccountJob) []jobs.AccountJob {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"action": action, "ids": []int64{listed[0].ID}})
		return apitest.ReadJSON[[]jobs.AccountJob](t, apitest.Request(t, f, "POST", "/api/admin/jobs", string(body), nil, 200))
	}
	listed := apitest.ReadJSON[[]jobs.AccountJob](t, apitest.Request(t, f, "GET", "/api/admin/jobs", "", nil, 200))
	if len(listed) != 1 || listed[0].Account != "Other" || listed[0].Status != "queued" {
		t.Fatalf("open jobs: %+v", listed)
	}
	if job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d", listed[0].ID), "", nil, 200)); job.ID != listed[0].ID {
		t.Fatalf("admin read of another account's job: %+v", job)
	}
	stopped := act("stop", listed)
	if len(stopped) != 1 || stopped[0].Status != "cancelled" {
		t.Fatalf("stop: %+v", stopped)
	}
	retried := act("retry", stopped)
	if len(retried) != 1 || retried[0].ID == listed[0].ID || retried[0].Status != "queued" || retried[0].AccountID != other.ID {
		t.Fatalf("retry: %+v", retried)
	}
	if cleared := act("clear", act("stop", retried)); len(cleared) != 0 {
		t.Fatalf("clear left %+v", cleared)
	}
	apitest.Request(t, f, "POST", "/api/admin/jobs", `{"action":"delete","ids":[1]}`, nil, 400).Body.Close()
}

// An administrator's Stop All stops every unfinished job: their own, Dream's, another account's,
// waiting ones and one still sending to Radiance.
func TestStopAllStopsEveryUnfinishedJob(t *testing.T) {
	t.Parallel()
	sending := make(chan struct{}, 1)
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			// Reading the body lets the server notice when Studio closes the request.
			_, _ = io.Copy(io.Discard, r.Body)
			select {
			case sending <- struct{}{}:
			default:
				t.Error("a waiting job started while Stop All ran")
			}
			<-r.Context().Done()
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	other, err := f.DB.Accounts.SignIn(t.Context(), "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	running := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202))
	<-sending
	for _, job := range []struct {
		account int64
		origin  string
	}{{1, "composer"}, {1, "dream"}, {other.ID, "composer"}, {other.ID, "dream"}} {
		apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,origin,request,status,created_at,updated_at)
			VALUES (?,'image',?,?,'{"prompt":"a wattle"}','queued',0,0)`, job.account, radiancefake.ImageModel, job.origin)
	}
	stopped := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", "/api/queue/cancel", "", nil, 200))
	if len(stopped) != 5 || stopped[4].ID != running.ID {
		t.Fatalf("Stop All stopped %+v", stopped)
	}
	if open, err := f.DB.Jobs.Stoppable(t.Context(), 0); err != nil || len(open) != 0 {
		t.Fatalf("left unfinished: %+v %v", open, err)
	}
}

func TestListJobsByID(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	other, err := f.DB.Accounts.SignIn(t.Context(), "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	first := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202))
	second := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a wattle"}}`, nil, 202))
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,origin,request,status,created_at,updated_at)
		VALUES (?,'image',?,'composer','{"prompt":"theirs"}','done',0,0)`, other.ID, radiancefake.ImageModel)
	var theirs int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT id FROM jobs WHERE account_id = ?`, other.ID).Scan(&theirs)
	}); err != nil {
		t.Fatal(err)
	}
	page := apitest.ReadJSON[struct{ Items []jobs.Job }](t,
		apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs?id=%d&id=%d&id=%d", first.ID, second.ID, theirs), "", nil, 200))
	if len(page.Items) != 2 || page.Items[0].ID != first.ID || page.Items[1].ID != second.ID {
		t.Fatalf("batch jobs returned %+v, want [%d %d]", page.Items, first.ID, second.ID)
	}
	apitest.Request(t, f, "GET", "/api/jobs?id=bogus", "", nil, 400).Body.Close()
}
