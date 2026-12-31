package monitoring_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Copy Diagnostics says whether Radiance answers and which build it runs, with its fleet and
// Studio's memory for an administrator alone.
func TestDiagnosticsReportRadiance(t *testing.T) {
	t.Parallel()
	type diagnostics struct {
		HeapBytes uint64
		Radiance  struct {
			Reachable     bool
			Version       string
			Cards, Models []json.RawMessage
		}
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	up := apitest.ReadJSON[diagnostics](t, apitest.Request(t, f, "GET", "/api/diagnostics", "", nil, 200))
	if !up.Radiance.Reachable || up.Radiance.Version != "fake" || len(up.Radiance.Models) == 0 || len(up.Radiance.Cards) == 0 || up.HeapBytes == 0 {
		t.Fatalf("a running Radiance reported to an administrator as %+v", up)
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	up = apitest.ReadJSON[diagnostics](t, apitest.Request(t, f, "GET", "/api/diagnostics", "", nil, 200))
	if !up.Radiance.Reachable || up.Radiance.Version != "fake" || up.Radiance.Models != nil || up.Radiance.Cards != nil || up.HeapBytes != 0 {
		t.Fatalf("a running Radiance reported to a user as %+v", up)
	}
	down := apitest.ReadJSON[diagnostics](t, apitest.Request(t, apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1"), "GET", "/api/diagnostics", "", nil, 200))
	if down.Radiance.Reachable || down.Radiance.Version != "" {
		t.Fatalf("an unreachable Radiance reported as %+v", down.Radiance)
	}
}

// An administrator's usage without an owner is every account's; anyone else's is only their own.
func TestUsageStatisticsEveryoneForAdministrators(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	other, err := f.DB.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at) VALUES
		(1,'image','radiance','mine','{}','done',?1,?1),(?2,'image','radiance','theirs','{}','done',?1,?1)`, now, other.ID)
	models := func(path string) []string {
		var out []string
		for _, row := range apitest.ReadJSON[[]statistics.UsageRecord](t, apitest.Request(t, f, "GET", path, "", nil, 200)) {
			out = append(out, row.Model)
		}
		slices.Sort(out)
		return out
	}
	if got := models("/api/usage-statistics"); !slices.Equal(got, []string{"mine", "theirs"}) {
		t.Fatalf("an administrator's Everyone left accounts out: %v", got)
	}
	if got := models(fmt.Sprintf("/api/usage-statistics?owner=%d", other.ID)); !slices.Equal(got, []string{"theirs"}) {
		t.Fatalf("one account's usage included another's: %v", got)
	}
	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	if got := models("/api/usage-statistics"); !slices.Equal(got, []string{"mine"}) {
		t.Fatalf("an ordinary account read others' usage: %v", got)
	}
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/usage-statistics?owner=%d", other.ID), "", nil, 403).Body.Close()
}
