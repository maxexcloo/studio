package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// upgrade has Studio upgrade what is owed as if it were idle, returning the upgrade it started once
// that finished, or a zero job for none.
func upgrade(t *testing.T, f apitest.Fixture) jobs.Job {
	t.Helper()
	latest := func() (id int64, status string) {
		t.Helper()
		err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), "SELECT id,status FROM jobs WHERE "+provenance.UpgradeJobSQL+" ORDER BY id DESC LIMIT 1").Scan(&id, &status)
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			t.Fatal(err)
		}
		return id, status
	}
	before, _ := latest()
	if err := f.Queue.UpgradeLiked(t.Context(), 0); err != nil {
		t.Fatal(err)
	}
	id, status := latest()
	if id == before {
		return jobs.Job{}
	}
	for deadline := time.Now().Add(10 * time.Second); status != "done"; _, status = latest() {
		if time.Now().After(deadline) {
			t.Fatalf("the upgrade is still %s", status)
		}
		time.Sleep(10 * time.Millisecond)
	}
	job, err := f.DB.Jobs.Job(t.Context(), 1, id)
	if err != nil {
		t.Fatal(err)
	}
	return job
}

func rate(t *testing.T, f apitest.Fixture, id int64, verdict string) {
	t.Helper()
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", id), fmt.Sprintf(`{"verdict":%q}`, verdict), nil, 200).Body.Close()
}

func TestDraftBulkImagesUpscale(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10}`, nil, 200).Body.Close()

	// A bulk image run meeting the threshold (count >= 10) drafts down to ~1K.
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","count":10,"size":"1536x1536"}}`, nil, 202).Body.Close()
	var bulk jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &bulk); err != nil || len(bulk.Results) != 10 {
		t.Fatalf("bulk draft job: %+v %v", bulk, err)
	}
	draft, err := f.DB.Items.Media(t.Context(), 1, bulk.Results[0].ID)
	if err != nil || draft.Settings.Size != "1024x1024" {
		t.Fatalf("bulk draft should scale to 1K: %+v %v", draft.Settings.Size, err)
	}

	// A run below the threshold keeps its requested resolution.
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a pair of gum trees","count":2,"size":"1536x1536"}}`, nil, 202).Body.Close()
	var small jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &small); err != nil || len(small.Results) != 2 {
		t.Fatalf("small run job: %+v %v", small, err)
	}
	single, err := f.DB.Items.Media(t.Context(), 1, small.Results[0].ID)
	if err != nil || single.Settings.Size != "1536x1536" {
		t.Fatalf("run below threshold should keep full size: %+v %v", single.Settings.Size, err)
	}

	// A liked draft stays as made while no upgrade is chosen, by default or as off.
	rate(t, f, draft.ID, "star")
	for _, mode := range []string{`{}`, `{"draftBulkImages":"off"}`} {
		apitest.Request(t, f, "PATCH", "/api/preferences", mode, nil, 200).Body.Close()
		if up := upgrade(t, f); up.ID != 0 {
			t.Fatalf("a liked draft was upgraded with upgrades %s: %+v", mode, up)
		}
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkImages":"upscale"}`, nil, 200).Body.Close()

	// Liking a bulk draft queues nothing. Studio upscales it once idle, telling nobody.
	rate(t, f, draft.ID, "star")
	if err := f.Queue.UpgradeLiked(t.Context(), time.Hour); err != nil {
		t.Fatal(err)
	}
	if jobs, err := f.DB.Jobs.Unfinished(t.Context()); err != nil || len(jobs) != 0 {
		t.Fatalf("a like started work at once: %+v %v", jobs, err)
	}
	up := upgrade(t, f)
	if up.Kind != "upscale" || up.ParentID == nil || *up.ParentID != draft.ID || !up.Background() {
		t.Fatalf("an idle Studio should upscale a liked draft: %+v", up)
	}
	upgraded, err := f.DB.Items.Media(t.Context(), 1, draft.ID)
	if err != nil || upgraded.UpscaleID == nil {
		t.Fatalf("liked bulk draft should hold its upscale: %+v %v", upgraded, err)
	}
	if listed, err := f.DB.Jobs.ListJobs(t.Context(), 1, 0, math.MaxInt64, 10); err != nil || slices.ContainsFunc(listed, jobs.Job.Unseen) {
		t.Fatalf("an upgrade is listed: %+v %v", listed, err)
	}

	// Liked again, it isn't upscaled again.
	rate(t, f, draft.ID, "neutral")
	rate(t, f, draft.ID, "star")
	if again := upgrade(t, f); again.ID != 0 {
		t.Fatalf("a draft was upscaled twice: %+v", again)
	}

	// One no longer liked, hidden, deleted or liked over a week ago is owed nothing, and one whose
	// upgrade failed waits for a new like.
	for n, change := range []string{"UPDATE media SET hidden=1 WHERE id=?", "UPDATE media SET deleted_at=1 WHERE id=?",
		fmt.Sprintf("UPDATE media_verdicts SET created_at=%d WHERE media_id=?", time.Now().AddDate(0, 0, -8).UnixMilli())} {
		id := bulk.Results[n+1].ID
		rate(t, f, id, "star")
		apitest.Exec(t, f, change, id)
	}
	rate(t, f, bulk.Results[4].ID, "star")
	rate(t, f, bulk.Results[4].ID, "neutral")
	failed := bulk.Results[5].ID
	rate(t, f, failed, "star")
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,parent_id,origin,origin_ref)
		VALUES (1,'upscale','m','{}','failed',?,0,?,'dream','draft')`, time.Now().UnixMilli(), failed)
	if up := upgrade(t, f); up.ID != 0 {
		t.Fatalf("a draft owed nothing was upgraded: %+v", up)
	}
	if state, err := f.DB.Jobs.QueueState(t.Context(), 1); err != nil || state.Failed != 0 {
		t.Fatalf("a failed upgrade is counted: %+v %v", state, err)
	}
	time.Sleep(2 * time.Millisecond)
	rate(t, f, failed, "neutral")
	rate(t, f, failed, "star")
	if up := upgrade(t, f); up.ParentID == nil || *up.ParentID != failed {
		t.Fatalf("a draft liked anew was not tried again: %+v", up)
	}
}

func TestDraftBulkImagesRemakeAndFallback(t *testing.T) {
	// Wrap the fake Radiance server so ImageModel advertises a native 1536x1536 size, and InpaintModel room for one.
	base := radiancefake.New()
	highRes := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" && !strings.HasPrefix(r.URL.Path, "/v1/models/") {
			base.ServeHTTP(w, r)
			return
		}
		rec := httptest.NewRecorder()
		base.ServeHTTP(rec, r)
		body := strings.ReplaceAll(rec.Body.String(), `"image_default_size":"1024x1024"`, `"image_default_size":"1536x1536","image_max_output_pixels":4194304`)
		body = strings.ReplaceAll(body, `"image_max_output_pixels":65536`, `"image_max_output_pixels":4194304`)
		for k, vals := range rec.Header() {
			if strings.EqualFold(k, "Content-Length") {
				continue
			}
			for _, v := range vals {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write([]byte(body))
	}))
	defer highRes.Close()

	f := apitest.Studio(t, t.TempDir(), highRes.URL)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()

	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10,"draftBulkImages":"remake"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"red cliffs","count":10,"seed":42}}`, nil, 202).Body.Close()
	var bulk jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &bulk); err != nil || len(bulk.Results) != 10 {
		t.Fatalf("bulk draft job: %+v %v", bulk, err)
	}
	draft, err := f.DB.Items.Media(t.Context(), 1, bulk.Results[0].ID)
	if err != nil || draft.Settings.Size != "1024x1024" {
		t.Fatalf("high-res model bulk draft should scale to 1K: %+v %v", draft.Settings.Size, err)
	}

	// Running the draft again isn't its upgrade, which it is still owed.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"parentId":%d,"action":"recreate","request":{"prompt":"red cliffs","size":"1024x1024"}}`,
		radiancefake.ImageModel, draft.ID), nil, 202).Body.Close()
	apitest.EventOf(t, events, "job.done")

	// Liking the draft has Studio remake it larger with the same seed, as the composer's.
	rate(t, f, draft.ID, "star")
	remake := upgrade(t, f)
	if remake.Kind != "image" || remake.Action != "recreate" || remake.ParentID == nil || *remake.ParentID != draft.ID {
		t.Fatalf("a liked draft should be remade: %+v", remake)
	}
	remade, err := f.DB.Items.Media(t.Context(), 1, remake.Results[0].ID)
	if err != nil || remade.Origin != provenance.OriginComposer || remade.OriginRef != "" {
		t.Fatalf("a remade draft is marked: %+v %v", remade, err)
	}
	w, h := radiance.Size(remade.Settings.Size)
	if w*h <= 1024*1024 || remade.Settings.Seed == nil || *remade.Settings.Seed != 42 {
		t.Fatalf("remade image should be >1K with same seed: size=%q seed=%v", remade.Settings.Size, remade.Settings.Seed)
	}

	// A liked edit is remade at its own strength from its reference. One whose mask isn't kept, or
	// whose reference has gone, is upscaled instead, as a remake would be another picture.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"red cliffs at dusk","count":10,"strength":0.3,"references":[{"id":%d}]}}`,
		radiancefake.InpaintModel, bulk.Results[1].ID), nil, 202).Body.Close()
	var edits jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &edits); err != nil || len(edits.Results) != 10 {
		t.Fatalf("bulk edit: %+v %v", edits, err)
	}
	like := func(n int) jobs.Job {
		t.Helper()
		rate(t, f, edits.Results[n].ID, "star")
		return upgrade(t, f)
	}
	again := like(0)
	if again.Kind != "image" || len(again.Results) != 1 {
		t.Fatalf("a liked edit was not remade: %+v", again)
	}
	edited, err := f.DB.Items.Media(t.Context(), 1, again.Results[0].ID)
	if err != nil || edited.Settings.Strength == nil || *edited.Settings.Strength != 0.3 || len(edited.Settings.References) != 1 {
		t.Fatalf("a liked edit was remade with %+v %v", edited.Settings, err)
	}
	apitest.Exec(t, f, fmt.Sprintf(`UPDATE jobs SET request = json_set(request, '$.mask', 'data:image/png;base64,AA==') WHERE id = %d`, edits.ID))
	if up := like(1); up.Kind != "upscale" {
		t.Fatalf("a masked edit was not upscaled: %+v", up)
	}
	apitest.Exec(t, f, fmt.Sprintf(`UPDATE jobs SET request = json_remove(request, '$.mask') WHERE id = %d`, edits.ID))
	apitest.Exec(t, f, fmt.Sprintf(`UPDATE media SET deleted_at = 1 WHERE id = %d`, bulk.Results[1].ID))
	if up := like(2); up.Kind != "upscale" {
		t.Fatalf("an edit without its reference was not upscaled: %+v", up)
	}

	// On a 1K-only model, remake mode falls back to upscaling the liked bulk draft.
	plain := httptest.NewServer(radiancefake.New())
	defer plain.Close()
	f2 := apitest.Studio(t, t.TempDir(), plain.URL)
	events2 := apitest.Stream(t, f2, "")
	apitest.Request(t, f2, "GET", "/api/models", "", nil, 200).Body.Close()

	apitest.Request(t, f2, "PATCH", "/api/preferences", `{"draftBulkMin":10,"draftBulkImages":"remake"}`, nil, 200).Body.Close()
	apitest.Request(t, f2, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"sand dunes","count":10}}`, nil, 202).Body.Close()
	var bulk2 jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events2, "job.done").Data, &bulk2); err != nil || len(bulk2.Results) != 10 {
		t.Fatalf("1K bulk draft job: %+v %v", bulk2, err)
	}
	rate(t, f2, bulk2.Results[0].ID, "star")
	fallback := upgrade(t, f2)
	if fallback.Kind != "upscale" || fallback.ParentID == nil || *fallback.ParentID != bulk2.Results[0].ID {
		t.Fatalf("1K model remake should fall back to upscale: %+v", fallback)
	}
}

// A scouted matrix is one bulk run: its scouts draft like the images held for later, even where the
// first round alone is under the threshold.
func TestDraftBulkImagesDraftsAScoutedMatrixAlike(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	const url = "/api/plugins/compare/comparisons"
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10,"draftBulkImages":"upscale"}`, nil, 200).Body.Close()
	type submission struct{ ID int64 }
	run := apitest.ReadJSON[submission](t, apitest.Request(t, f, "POST", url, fmt.Sprintf(
		`{"prompt":"","matrix":{"base":{"kind":"image","model":"","settings":{"size":"1536x1536"}},"prompts":["a gum tree"],"models":[%q,%q],"count":10,"scout":true}}`,
		radiancefake.ImageModel, radiancefake.ColdModel), nil, 202))
	sizes := func() (out map[string]int) {
		t.Helper()
		out = map[string]int{}
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(t.Context(), `SELECT request->>'$.size',count(*) FROM jobs WHERE kind='image' GROUP BY 1`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var size string
				var n int
				if err := rows.Scan(&size, &n); err != nil {
					return err
				}
				out[size] = n
			}
			return rows.Err()
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := sizes(); len(got) != 1 || got["1024x1024"] != 4 {
		t.Fatalf("the scouts should draft: %v", got)
	}
	apitest.Request(t, f, "POST", fmt.Sprint(url, "/", run.ID, "/continue"), fmt.Sprintf(`{"models":[%q]}`, radiancefake.ImageModel), nil, 202).Body.Close()
	if got := sizes(); len(got) != 1 || got["1024x1024"] != 12 {
		t.Fatalf("the rest should match the scouts: %v", got)
	}
	// Liking a scout upgrades it, though its round alone is no bulk run.
	var scout int64
	for deadline := time.Now().Add(10 * time.Second); scout == 0; time.Sleep(10 * time.Millisecond) {
		err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `SELECT m.id FROM media m JOIN comparison_variants v ON v.job_id=m.job_id
				JOIN jobs j ON j.id=v.job_id WHERE v.position=0 AND j.status='done'`).Scan(&scout)
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) || time.Now().After(deadline) {
			t.Fatalf("the first scout didn't finish: %v", err)
		}
	}
	rate(t, f, scout, "star")
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if left, err := f.DB.Jobs.Unfinished(t.Context()); err != nil || time.Now().After(deadline) {
			t.Fatalf("the comparison didn't finish: %d left, %v", len(left), err)
		} else if len(left) == 0 {
			break
		}
	}
	if up := upgrade(t, f); up.Kind != "upscale" || *up.ParentID != scout {
		t.Fatalf("a liked scout was not upscaled: %+v", up)
	}
	// One that failed runs again at the same size.
	apitest.Exec(t, f, `UPDATE jobs SET status='failed' WHERE id=(SELECT job_id FROM comparison_variants WHERE position=0)`)
	apitest.Request(t, f, "POST", fmt.Sprint(url, "/", run.ID, "/variants/0/retry"), "", nil, 202).Body.Close()
	if got := sizes(); len(got) != 1 || got["1024x1024"] != 13 {
		t.Fatalf("a retry should match the rest: %v", got)
	}
}

// A request split across calls drafts as one, and its images stay drafts whatever the setting is
// later, so every way to like one has Studio upgrade it.
func TestEveryLikeUpgradesABulkDraft(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "library": library.Plugin{}, "mcp": mcp.Plugin{}},
		map[string]config.Plugin{"compare": {Enabled: true}, "mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	events := apitest.Stream(t, f, "")
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).Token
	call := func(tool, arguments string) {
		t.Helper()
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, tool, arguments),
			map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}, 200)).Result
		if reply.IsError {
			t.Fatalf("%s %s: %+v", tool, arguments, reply)
		}
	}
	finished := func(kind string) (job jobs.Job) {
		t.Helper()
		apitest.Until(t, events, func(e apitest.Event) bool {
			return e.Kind == "job.done" && json.Unmarshal(e.Data, &job) == nil && job.Kind == kind
		})
		return job
	}
	upgraded := func(how string, id int64) {
		t.Helper()
		if up := upgrade(t, f); up.ParentID == nil || *up.ParentID != id {
			t.Fatalf("%s: liked draft %d but upscaled %+v", how, id, up)
		}
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10,"draftBulkImages":"upscale"}`, nil, 200).Body.Close()

	// Five images of a request for forty, each prompt with a title of its own.
	call("generate", `{"prompts":["a gum tree","a wattle","a banksia","a grevillea","a waratah"],"titles":["Gum","Wattle","Banksia","Grevillea","Waratah"],
		"count":1,"size":"1536x1536","total":40,"models":["`+radiancefake.ImageModel+`"]}`)
	var drafts []int64
	for range 5 {
		drafts = append(drafts, finished("image").Results[0].ID)
	}
	for _, id := range drafts {
		if item, err := f.DB.Items.Media(t.Context(), 1, id); err != nil || item.Settings.Size != "1024x1024" {
			t.Fatalf("part of a bulk request made at %q: %v", item.Settings.Size, err)
		}
	}
	// A small request is not bulk, though its images are as small.
	call("generate", `{"prompts":["a fig","a lilly pilly"],"count":1,"size":"1024x1024","models":["`+radiancefake.ImageModel+`"]}`)
	plain := finished("image").Results[0].ID
	finished("image")

	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":0}`, nil, 200).Body.Close()
	call("gallery", fmt.Sprintf(`{"action":"like","ids":[%d,%d]}`, plain, drafts[0]))
	upgraded("Chat and MCP's like", drafts[0])
	apitest.Request(t, f, "POST", "/api/media/bulk", fmt.Sprintf(`{"action":"star","ids":[%d]}`, drafts[1]), nil, 200).Body.Close()
	upgraded("a selection's like", drafts[1])
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"wind","references":[{"id":%d,"role":"start"}]}}`,
		radiancefake.VideoModel, drafts[2]), nil, 202).Body.Close()
	finished("video")
	upgraded("animating", drafts[2])

	comparison := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons", fmt.Sprintf(
		`{"prompt":"a gum tree","variants":[{"kind":"image","model":%q,"settings":{"count":1}},{"kind":"image","model":%q,"settings":{"count":1}}]}`,
		radiancefake.ImageModel, radiancefake.ImageModel), nil, 202))
	side := finished("image").Results[0].ID
	finished("image")
	apitest.Exec(t, f, "UPDATE media SET draft = 1 WHERE id = ?", side)
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/plugins/compare/comparisons/%d/winner", comparison.ID), fmt.Sprintf(`{"mediaId":%d}`, side), nil, 204).Body.Close()
	upgraded("a comparison's pick", side)

	if up := upgrade(t, f); up.ID != 0 {
		t.Fatalf("an upgraded draft was upgraded again: %+v", up)
	}
}

// A model whose card needs about four megapixels is never drafted or run under them, whoever asks, and
// its full-size bulk run is no draft to upgrade.
func TestBulkImagesKeepToTheModelsFewestPixels(t *testing.T) {
	t.Parallel()
	base := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			base.ServeHTTP(w, r)
			return
		}
		rec := httptest.NewRecorder()
		base.ServeHTTP(rec, r)
		body := strings.ReplaceAll(rec.Body.String(), `"image_default_size":"1024x1024"`, `"image_default_size":"2048x2048","image_max_output_pixels":4194304,"image_size_multiple":32`)
		body = strings.ReplaceAll(body, `"family_name":"sdxl"`, `"family_name":"sdxl","min_pixels":4194304,"speed":"fast"`)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}, "mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).Token
	generate := func(arguments string) apitest.ToolReply {
		t.Helper()
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompts":["a gum tree"],"models":[%q],%s}}}`, radiancefake.ImageModel, arguments),
			map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}, 200)).Result
	}
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10,"draftBulkImages":"upscale"}`, nil, 200).Body.Close()
	newest := func() (size string, draft bool) {
		t.Helper()
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `SELECT coalesce(request->>'$.size',''),draft FROM jobs ORDER BY id DESC LIMIT 1`).Scan(&size, &draft)
		}); err != nil {
			t.Fatal(err)
		}
		return size, draft
	}
	for arguments, want := range map[string]string{
		`"count":10,"aspect":"2:3"`:     "1664x2496",
		`"count":10,"size":"1664x2496"`: "1664x2496",
		`"count":10,"resolution":"2K"`:  "2048x2048",
		`"count":1,"aspect":"portrait"`: "1664x2496",
	} {
		if reply := generate(arguments); reply.IsError {
			t.Fatalf("%s: %+v", arguments, reply)
		}
		if size, draft := newest(); size != want || draft {
			t.Errorf("%s ran at %s, draft %v, want %s", arguments, size, draft, want)
		}
	}
	for _, arguments := range []string{`"count":10,"resolution":"1K"`, `"count":10,"size":"832x1248"`, `"count":1,"size":"1024x1024"`} {
		if reply := generate(arguments); !reply.IsError {
			t.Errorf("%s was accepted: %+v", arguments, reply)
		}
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","count":10,"size":"832x1248"}}`, nil, 400).Body.Close()
}
