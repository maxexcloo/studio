package personal_test

import (
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Groups decide LoRA access; a person turns off only uncensored models for themselves.
func TestPeopleTurnOffOnlyUncensoredModels(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	apitest.Request(t, f, "PUT", "/api/me/features", `{"loras":true}`, nil, 400).Body.Close()
	account := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200))
	if !account.Access.Features["loras"] || account.Access.Features["uncensoredModels"] {
		t.Fatalf("features after turning off uncensored models: %v", account.Access.Features)
	}
	if !slices.Equal(account.Access.Off, []string{"uncensoredModels"}) {
		t.Fatalf("what the person turned off themselves: %v", account.Access.Off)
	}
	account = apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200))
	if !account.Access.Features["uncensoredModels"] || len(account.Access.Off) != 0 {
		t.Fatalf("access after turning uncensored models on again: %+v", account.Access)
	}
}

// Stats count days as the timeline heads them, across a daylight-saving change.
func TestStatsBucketDaysInTheNamedTimeZone(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	// 23:30 in Sydney on the day before and the day daylight saving ended.
	items := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "Gum trees", Params: "{}", Width: 64, Height: 64, Created: time.Date(2026, 4, 4, 12, 30, 0, 0, time.UTC).UnixMilli()},
		{Kind: "image", Prompt: "Creek", Params: "{}", Width: 64, Height: 64, Created: time.Date(2026, 4, 5, 13, 30, 0, 0, time.UTC).UnixMilli()},
	})
	apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'image','fixture','{}','done',0,0)`)
	apitest.Exec(t, f, "UPDATE media SET job_id = (SELECT max(id) FROM jobs) WHERE id IN (?, ?)", items[0], items[1])
	stats := apitest.ReadJSON[statistics.AccountStats](t, apitest.Request(t, f, "GET", "/api/stats?timeZone=Australia/Sydney", "", nil, 200))
	days := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline?sort=oldest&timeZone=Australia/Sydney", "", nil, 200))
	if stats.FirstDay != "2026-04-04" || stats.LongestStreak != 2 || len(days) != 2 || days[0].Period != stats.FirstDay {
		t.Fatalf("stats %+v, timeline %+v", stats, days)
	}
	apitest.Request(t, f, "GET", "/api/stats?timeZone=Nowhere/Else", "", nil, 400).Body.Close()
}
