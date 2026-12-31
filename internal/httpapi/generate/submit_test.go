package generate_test

import (
	"database/sql"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestEstimateScalesRecentJobs(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	type estimate struct {
		Seconds *float64
		Samples int
	}
	path, body := "/api/estimate", `{"kind":"image","model":"fixture-image","request":{"prompt":"a gum tree","count":2,"steps":10}}`
	if got := apitest.ReadJSON[estimate](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Samples != 0 || got.Seconds != nil {
		t.Fatalf("estimate without history: %+v", got)
	}
	me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	// Queued from 0 to 1000 ms, then ran 4 s; the job without a start time has no run time.
	err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,started_at,updated_at)
			VALUES (?1,'image','fixture-image','{"num_inference_steps":20}','done',0,1000,5000),
			       (?1,'image','fixture-image','{"num_inference_steps":20}','done',0,NULL,90000)`, me.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := apitest.ReadJSON[estimate](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Samples != 1 || got.Seconds == nil || *got.Seconds != 2 {
		t.Fatalf("estimate should halve the steps of a 4 s run and keep two results in parallel: %+v", got)
	}
	// A waiting job is ahead of the next one, for as long as its model usually runs; Chat's waits
	// behind a direct run.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,origin,created_at,updated_at)
			VALUES (?1,'image','fixture-image','{"num_inference_steps":20}','queued','composer',0,0),
			       (?1,'image','fixture-image','{"num_inference_steps":20}','queued','chat',0,0)`, me.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := apitest.ReadJSON[struct{ Wait float64 }](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Wait != 4 {
		t.Fatalf("estimate should wait 4 s behind the queued job: %+v", got)
	}
	// A waiting video starts after the image, however long it has waited.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,origin,created_at,started_at,updated_at)
			VALUES (?1,'video','fixture-video','{}','done','composer',0,1000,7000),
			       (?1,'video','fixture-video','{}','queued','composer',0,NULL,0)`, me.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := apitest.ReadJSON[struct{ Wait float64 }](t, apitest.Request(t, f, "POST", path, body, nil, 200)); got.Wait != 4 {
		t.Fatalf("estimate should not wait behind the queued video: %+v", got)
	}
	apitest.Request(t, f, "POST", path, `{"kind":"sound","model":"fixture-image","request":{}}`, nil, 400).Body.Close()
}
