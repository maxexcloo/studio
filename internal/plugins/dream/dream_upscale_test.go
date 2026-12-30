package dream_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestDreamUpscalesKeptResultsAtTheChosenScale(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 0,
			"daily-limit-videos": 0, "unseen-limit": 60, "idle-minutes": 0}},
		"taste": {Enabled: true},
	}), radiancefake.ImageModel)
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"upscaleKept":"8x"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"upscaleKept":"4x"}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	type result struct {
		ID      int64
		Results []struct{ ID int64 }
	}
	picture := func(prompt string) (made result) {
		apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":"fixture-image","request":{"prompt":%q}}`, prompt), nil, 202).Body.Close()
		if json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &made) != nil || len(made.Results) != 1 {
			t.Fatal("the card's image was not made")
		}
		return made
	}
	made := picture("a lantern in fog")
	apitest.Exec(t, f, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at) VALUES (1,'single',1,'image','ready','a lantern in fog','New idea',1)`)
	apitest.Exec(t, f, `INSERT INTO dream_jobs(card_id,job_id) VALUES (1,?)`, made.ID)
	apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/1/verdict", dreamAPI), `{"action":"keep"}`, nil, 204).Body.Close()
	// A character kept since comes no sooner, as their pictures stay as made.
	apitest.Exec(t, f, `INSERT INTO dream_cards(id,account_id,format,members,source,kind,status,prompt,reason,created_at,decided_at)
		VALUES (2,1,'set',6,'character','image','decided','a sailor','Someone new',1,?)`, time.Now().Add(time.Hour).UnixMilli())
	apitest.Exec(t, f, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (2,?,'keep')`, picture("a sailor").Results[0].ID)

	// Once Dream runs and the account's own work is idle, it upscales the kept result as its own work.
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	var upscale jobs.Job
	if json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &upscale) != nil || upscale.Kind != "upscale" || upscale.Origin != "dream" ||
		upscale.ParentID == nil || *upscale.ParentID != made.Results[0].ID || len(upscale.Results) != 1 {
		t.Fatalf("kept result's upscale: %+v", upscale)
	}
	source, err := f.DB.Items.Media(t.Context(), 1, made.Results[0].ID)
	copy, err2 := f.DB.Items.Media(t.Context(), 1, upscale.Results[0].ID)
	if err != nil || err2 != nil || source.UpscaleID == nil || *source.UpscaleID != copy.ID || copy.Width != 4*source.Width {
		t.Fatalf("source %+v, copy %+v: %v %v", source, copy, err, err2)
	}
}

// A liked bulk draft's upgrade waits for Dream's hours where Dream runs, and for none where it is paused.
func TestLikedDraftsWaitForDreamsHours(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	opens := time.Now().UTC().Add(6 * time.Hour)
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 0, "daily-limit-videos": 0,
			"unseen-limit": 60, "idle-minutes": 0, "window": opens.Format("15:04") + "-" + opens.Add(time.Hour).Format("15:04")}},
		"taste": {Enabled: true},
	}, func(services *plugin.Services) { services.Switches.Location = time.UTC }), radiancefake.ImageModel)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"a lantern in fog"}}`, nil, 202).Body.Close()
	var made jobs.Job
	if json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &made) != nil || len(made.Results) != 1 {
		t.Fatal("the draft was not made")
	}
	apitest.Exec(t, f, "UPDATE media SET draft=1")
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", made.Results[0].ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	upgrades := func() (n int) {
		t.Helper()
		if err := f.Queue.UpgradeLiked(t.Context(), 0); err != nil {
			t.Fatal(err)
		}
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM jobs WHERE "+provenance.UpgradeJobSQL).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkImages":"upscale"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	if n := upgrades(); n != 0 {
		t.Fatalf("%d upgrades began outside Dream's hours", n)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	if n := upgrades(); n != 1 {
		t.Fatalf("%d upgrades began with Dream paused, want 1", n)
	}
}
