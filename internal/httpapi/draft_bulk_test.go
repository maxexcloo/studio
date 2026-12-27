package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestDraftBulkImagesUpscale(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")

	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10,"draftBulkImages":"upscale"}`, nil, 200).Body.Close()

	// A bulk image run meeting the threshold (count >= 10) drafts down to ~1K.
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","count":10,"size":"1536x1536"}}`, nil, 202).Body.Close()
	var bulk store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &bulk); err != nil || len(bulk.Results) != 10 {
		t.Fatalf("bulk draft job: %+v %v", bulk, err)
	}
	draft, err := f.DB.Media(t.Context(), 1, bulk.Results[0].ID)
	if err != nil || draft.Settings.Size != "1024x1024" {
		t.Fatalf("bulk draft should scale to 1K: %+v %v", draft.Settings.Size, err)
	}

	// A run below the threshold keeps its requested resolution.
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a pair of gum trees","count":2,"size":"1536x1536"}}`, nil, 202).Body.Close()
	var small store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &small); err != nil || len(small.Results) != 2 {
		t.Fatalf("small run job: %+v %v", small, err)
	}
	single, err := f.DB.Media(t.Context(), 1, small.Results[0].ID)
	if err != nil || single.Settings.Size != "1536x1536" {
		t.Fatalf("run below threshold should keep full size: %+v %v", single.Settings.Size, err)
	}

	// Liking a bulk draft queues one upscale attached to the item.
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", draft.ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	var up store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &up); err != nil || up.Kind != "upscale" || up.ParentID == nil || *up.ParentID != draft.ID {
		t.Fatalf("liked bulk draft should queue an upscale: %+v %v", up, err)
	}
	upgraded, err := f.DB.Media(t.Context(), 1, draft.ID)
	if err != nil || upgraded.UpscaleID == nil || *upgraded.UpscaleID != up.Results[0].ID {
		t.Fatalf("liked bulk draft should hold its upscale: %+v %v", upgraded, err)
	}

	// Un-liking and re-liking the same draft must not queue a second upscale.
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", draft.ID), `{"verdict":"neutral"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", draft.ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	var upscales int
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), `SELECT count(*) FROM jobs WHERE kind='upscale' AND parent_id=?`, draft.ID).Scan(&upscales)
	}); err != nil || upscales != 1 {
		t.Fatalf("expected 1 upscale job, got %d (%v)", upscales, err)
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
	var bulk store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &bulk); err != nil || len(bulk.Results) != 10 {
		t.Fatalf("bulk draft job: %+v %v", bulk, err)
	}
	draft, err := f.DB.Media(t.Context(), 1, bulk.Results[0].ID)
	if err != nil || draft.Settings.Size != "1024x1024" {
		t.Fatalf("high-res model bulk draft should scale to 1K: %+v %v", draft.Settings.Size, err)
	}

	// Liking the draft queues a native higher-res remake with the same seed.
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", draft.ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	var remake store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &remake); err != nil || remake.Kind != "image" || remake.Action != "recreate" || remake.ParentID == nil || *remake.ParentID != draft.ID {
		t.Fatalf("liked draft should queue a native remake: %+v %v", remake, err)
	}
	remade, err := f.DB.Media(t.Context(), 1, remake.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	w, h := radiance.Size(remade.Settings.Size)
	if w*h <= 1024*1024 || remade.Settings.Seed == nil || *remade.Settings.Seed != 42 {
		t.Fatalf("remade image should be >1K with same seed: size=%q seed=%v", remade.Settings.Size, remade.Settings.Seed)
	}

	// A liked edit is remade at its own strength from its reference. One whose mask isn't kept, or
	// whose reference has gone, is upscaled instead, as a remake would be another picture.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"red cliffs at dusk","count":10,"strength":0.3,"references":[{"id":%d}]}}`,
		radiancefake.InpaintModel, bulk.Results[1].ID), nil, 202).Body.Close()
	var edits store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &edits); err != nil || len(edits.Results) != 10 {
		t.Fatalf("bulk edit: %+v %v", edits, err)
	}
	like := func(n int) (up store.Job) {
		t.Helper()
		apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", edits.Results[n].ID), `{"verdict":"star"}`, nil, 200).Body.Close()
		if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &up); err != nil {
			t.Fatal(err)
		}
		return up
	}
	again := like(0)
	if again.Kind != "image" || len(again.Results) != 1 {
		t.Fatalf("a liked edit was not remade: %+v", again)
	}
	edited, err := f.DB.Media(t.Context(), 1, again.Results[0].ID)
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
	var bulk2 store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events2, "job.done").Data, &bulk2); err != nil || len(bulk2.Results) != 10 {
		t.Fatalf("1K bulk draft job: %+v %v", bulk2, err)
	}
	apitest.Request(t, f2, "PUT", fmt.Sprintf("/api/media/%d/verdict", bulk2.Results[0].ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	var fallback store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events2, "job.done").Data, &fallback); err != nil || fallback.Kind != "upscale" || fallback.ParentID == nil || *fallback.ParentID != bulk2.Results[0].ID {
		t.Fatalf("1K model remake should fall back to upscale: %+v %v", fallback, err)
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
	var upscales int
	for deadline := time.Now().Add(10 * time.Second); scout == 0; time.Sleep(10 * time.Millisecond) {
		err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `SELECT m.id FROM media m JOIN comparison_variants v ON v.job_id=m.job_id
				JOIN jobs j ON j.id=v.job_id WHERE v.position=0 AND j.status='done'`).Scan(&scout)
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) || time.Now().After(deadline) {
			t.Fatalf("the first scout didn't finish: %v", err)
		}
	}
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", scout), `{"verdict":"star"}`, nil, 200).Body.Close()
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), `SELECT count(*) FROM jobs WHERE kind='upscale' AND parent_id=?`, scout).Scan(&upscales)
	}); err != nil || upscales != 1 {
		t.Fatalf("a liked scout should queue its upscale: %d %v", upscales, err)
	}
	// One that failed runs again at the same size.
	apitest.Exec(t, f, `UPDATE jobs SET status='failed' WHERE id=(SELECT job_id FROM comparison_variants WHERE position=0)`)
	apitest.Request(t, f, "POST", fmt.Sprint(url, "/", run.ID, "/variants/0/retry"), "", nil, 202).Body.Close()
	if got := sizes(); len(got) != 1 || got["1024x1024"] != 13 {
		t.Fatalf("a retry should match the rest: %v", got)
	}
}
