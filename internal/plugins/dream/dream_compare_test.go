package dream_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
)

func TestCompareRunVoteAndReuse(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"compare": {Enabled: true},
		"taste":   {Enabled: true},
	})
	me := apitest.ReadJSON[struct {
		ID             int64
		EnabledPlugins []string
		Version        string
	}](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	if me.ID == 0 || !slices.Equal(me.EnabledPlugins, []string{"compare", "taste"}) || me.Version != "fixture" {
		t.Fatalf("plugin registry: %+v", me)
	}
	url := "/api/plugins/compare/comparisons"
	events := apitest.Stream(t, f, "")
	input := fmt.Sprintf(`{"title":"Coral Study","prompt":"a coral garden","variants":[
		{"kind":"image","model":%[1]q,"settings":{"seed":7}},
		{"kind":"image","model":%[1]q,"settings":{"seed":8}}]}`, radiancefake.ImageModel)
	type submitted struct {
		ID     int64
		JobIDs []int64
	}
	started := apitest.ReadJSON[submitted](t, apitest.Request(t, f, "POST", url, input, nil, 202))
	if len(started.JobIDs) != 2 {
		t.Fatalf("wrong batch: %+v", started)
	}
	path := url + "/" + strconv.FormatInt(started.ID, 10)
	apitest.EventOf(t, events, "job.done")
	apitest.EventOf(t, events, "job.done")
	type run struct {
		ID       int64
		Seed     *int64
		Status   string
		Variants []struct {
			Media []struct{ ID int64 }
		}
	}
	got := apitest.ReadJSON[run](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if got.Status != "ready" || len(got.Variants) != 2 || len(got.Variants[1].Media) != 1 {
		t.Fatalf("incomplete comparison: %+v", got)
	}
	var seeds string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT group_concat(seed ORDER BY position) FROM comparison_variants WHERE comparison_id=?", got.ID).Scan(&seeds)
	}); err != nil || seeds != "7,8" || got.Seed != nil {
		t.Fatalf("variant seeds = %q, shared %v: %v", seeds, got.Seed, err)
	}
	liked := got.Variants[1].Media[0].ID
	ref := strconv.FormatInt(started.ID, 10)
	if made, err := f.DB.Items.Media(t.Context(), 1, liked); err != nil || made.Origin != "compare" || made.OriginRef != ref || apitest.SetName(t, f, made.SetID) != "compare:" {
		t.Fatalf("a comparison's result should name it and share its run: %+v %v", made, err)
	}
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", liked), `{"verdict":"star"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/media/", got.Variants[0].Media[0].ID), "", nil, 204).Body.Close()
	if got = apitest.ReadJSON[run](t, apitest.Request(t, f, "GET", path, "", nil, 200)); len(got.Variants[0].Media) != 0 {
		t.Fatalf("comparison listed deleted media: %+v", got)
	}
	template := apitest.ReadJSON[struct {
		Variants []struct {
			Settings map[string]json.RawMessage
		}
	}](t, apitest.Request(t, f, "GET", path+"/recreate", "", nil, 200))
	if len(template.Variants) != 2 || string(template.Variants[0].Settings["seed"]) != "7" {
		t.Fatalf("comparison template lost generation options: %+v", template)
	}
	appendInput := fmt.Sprintf(`{"variants":[{"label":"Detail","kind":"image","model":%q,"settings":{"seed":9}}]}`, radiancefake.ImageModel)
	appended := apitest.ReadJSON[submitted](t, apitest.Request(t, f, "POST", path+"/variants", appendInput, nil, 202))
	if appended.ID != started.ID || len(appended.JobIDs) != 1 {
		t.Fatalf("variant did not join the comparison: %+v", appended)
	}
	apitest.EventOf(t, events, "job.done")
	apitest.Request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	apitest.Request(t, f, "POST", path+"/again", "", nil, 404).Body.Close()
	apitest.Request(t, f, "POST", path+"/restore", "", nil, 204).Body.Close()
	rerun := apitest.ReadJSON[submitted](t, apitest.Request(t, f, "POST", path+"/again", "", nil, 202))
	if rerun.ID == started.ID || len(rerun.JobIDs) != 3 {
		t.Fatalf("rerun should preserve the original: %+v", rerun)
	}
	for range rerun.JobIDs {
		apitest.EventOf(t, events, "job.done")
	}
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	paused := apitest.ReadJSON[submitted](t, apitest.Request(t, f, "POST", path+"/again", "", nil, 202))
	cancelled := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", "/api/queue/cancel", "", nil, 200))
	if len(cancelled) != 3 || cancelled[0].Status != "cancelled" || cancelled[0].Retryable {
		t.Fatalf("comparison jobs should not be retryable: %+v", cancelled)
	}
	apitest.Request(t, f, "POST", fmt.Sprint("/api/jobs/", cancelled[0].ID, "/retry"), "", nil, 409).Body.Close()
	variant := fmt.Sprintf("%s/%d/variants/%d/retry", url, paused.ID, 0)
	retried := apitest.ReadJSON[submitted](t, apitest.Request(t, f, "POST", variant, "", nil, 202))
	again := apitest.ReadJSON[struct{ Variants []struct{ JobID int64 } }](t, apitest.Request(t, f, "GET", fmt.Sprint(url, "/", paused.ID), "", nil, 200))
	if len(retried.JobIDs) != 1 || again.Variants[0].JobID != retried.JobIDs[0] {
		t.Fatalf("a retried variant should run again in its place: %+v %+v", retried, again)
	}
	apitest.Request(t, f, "POST", variant, "", nil, 404).Body.Close()
}

// Pick Winner likes the winner in place of an earlier pick, and Dream learns from what the sides varied.
func TestComparePickWinnerTeachesDream(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"compare": {Enabled: true},
		"dream":   {Enabled: true, Settings: map[string]any{}},
		"taste":   {Enabled: true},
	}), radiancefake.ImageModel)
	events := apitest.Stream(t, f, "")
	input := fmt.Sprintf(`{"prompt":"a lighthouse","variants":[
		{"kind":"image","model":%[1]q,"settings":{"seed":7,"guidance":3}},
		{"kind":"image","model":%[1]q,"settings":{"seed":7,"guidance":5}}]}`, radiancefake.ImageModel)
	started := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons", input, nil, 202))
	apitest.EventOf(t, events, "job.done")
	apitest.EventOf(t, events, "job.done")
	path := fmt.Sprint("/api/plugins/compare/comparisons/", started.ID)
	type run struct {
		WinnerID int64
		Variants []struct{ Media []items.Media }
	}
	got := apitest.ReadJSON[run](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	low, high := got.Variants[0].Media[0].ID, got.Variants[1].Media[0].ID
	verdicts := func() string {
		got = apitest.ReadJSON[run](t, apitest.Request(t, f, "GET", path, "", nil, 200))
		return got.Variants[0].Media[0].Verdict + "," + got.Variants[1].Media[0].Verdict
	}
	apitest.Request(t, f, "PUT", path+"/winner", fmt.Sprintf(`{"mediaId":%d}`, low), nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", path+"/winner", fmt.Sprintf(`{"mediaId":%d}`, high), nil, 204).Body.Close()
	if v := verdicts(); v != "neutral,star" || got.WinnerID != high {
		t.Fatalf("picking again should replace the earlier pick: %s, winner %d", v, got.WinnerID)
	}
	apitest.Request(t, f, "PUT", path+"/winner", `{"mediaId":999999}`, nil, 404).Body.Close()
	learnt := apitest.ReadJSON[struct{ Learnt map[string]float64 }](t, apitest.Request(t, f, "GET", dreamAPI+"/like-rates", "", nil, 200)).Learnt
	cfg := "cfg:" + radiancefake.ImageModel + ":"
	if learnt[cfg+"5"] <= 0 || learnt[cfg+"3"] >= 0 {
		t.Fatalf("Dream should learn the picked guidance: %v", learnt)
	}
	apitest.Request(t, f, "PUT", path+"/winner", `{"mediaId":null}`, nil, 204).Body.Close()
	if v := verdicts(); v != "neutral,neutral" || got.WinnerID != 0 {
		t.Fatalf("clearing the winner should take its like: %s, winner %d", v, got.WinnerID)
	}
}

// With only a cloud model chosen and the provider's quota under Stops Cloud At, Dream makes its
// cards in the cloud, and its status counts them. While someone is here it does so with a local model
// chosen too, and a local card waiting stays unmade either way.
func TestDreamMakesCloudCardsWithinTheQuota(t *testing.T) {
	t.Parallel()
	radiance := httptest.NewServer(radiancefake.New())
	defer radiance.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v8/management/credentials":
			io.WriteString(w, `{"files":[{"provider":"xai","auth_index":"a"}]}`)
			return
		case "/v8/management/requests/api-call":
			io.WriteString(w, `{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":20,\"currentPeriod\":{\"end\":\"2999-01-01T00:00:00Z\"}}}"}`)
			return
		}
		var args struct{ Model, Prompt string }
		if r.URL.Path != "/v1/images/generations" || json.NewDecoder(r.Body).Decode(&args) != nil ||
			args.Model != "grok-imagine-image" || args.Prompt == "" || r.Header.Get("Authorization") != "Bearer fixture" {
			http.Error(w, "bad gateway request", http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, apitest.PNG)
	}))
	defer upstream.Close()
	for _, models := range [][]string{{"grok-imagine-image"}, {radiancefake.ImageModel, "grok-imagine-image"}} {
		f := apitest.UseInDream(t, apitest.PluginStudio(t, radiance.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
			"cloud": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_DREAM_CLOUD",
				"grok-usage": map[string]any{"url": upstream.URL, "management-key-env": "STUDIO_TEST_CLIPROXY_MANAGEMENT"}}},
			"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1}},
			"taste": {Enabled: true},
		}), models...)
		now := time.Now().UnixMilli()
		apitest.Exec(t, f, `INSERT INTO jobs(account_id,kind,model,request,origin,status,created_at,updated_at) VALUES (1,'image','x','{}','composer','done',?,?)`, now, now)
		apitest.Exec(t, f, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,provider,source) VALUES (1,'single','image','pending','a reef','x',?,'radiance','explore')`, now)
		events := apitest.Stream(t, f, "")
		apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
		waitDream(t, events, "dream.card", "ready")
		if cards := dreamCards(t, f); len(cards) != 1 || len(cards[0].Jobs) != 1 || cards[0].Jobs[0].Model != "grok-imagine-image" {
			t.Fatalf("Dream should make its card in the cloud: %+v", cards)
		}
		state := apitest.ReadJSON[struct {
			Cloud *struct {
				Today int
				Held  bool
			}
		}](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
		if state.Cloud == nil || state.Cloud.Today != 1 || state.Cloud.Held {
			t.Fatalf("Dream's status should count today's cloud card: %+v", state.Cloud)
		}
		var local int
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRow("SELECT count(*) FROM jobs WHERE origin='dream' AND provider='radiance'").Scan(&local)
		}); err != nil || local != 0 {
			t.Fatalf("a local card ran while someone was here: %d, %v", local, err)
		}
	}
}

// An account without cloud models dreams on Radiance though a cloud model is chosen.
func TestDreamFallsBackToRadianceWithoutCloudModels(t *testing.T) {
	t.Parallel()
	radiance := httptest.NewServer(radiancefake.New())
	defer radiance.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, radiance.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": radiance.URL, "api-key-env": "STUDIO_TEST_DREAM_CLOUD"}},
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1}},
		"taste": {Enabled: true},
	}), radiancefake.ImageModel, "grok-imagine-image")
	if _, err := f.DB.Accounts.SetPersonalFeatures(t.Context(), 1, map[string]bool{"cloudModels": true}); err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitState(t, f, "quota_reached", "")
	if cards := dreamCards(t, f); len(cards) != 1 || len(cards[0].Jobs) != 1 || cards[0].Jobs[0].Model != radiancefake.ImageModel {
		t.Fatalf("Dream did not fall back to Radiance: %+v", cards)
	}
}

func TestDreamProjectInboxAndDailyCeiling(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"compare": {Enabled: true},
		"dream":   {Enabled: true, Settings: map[string]any{"daily-limit-images": 2}},
		"taste":   {Enabled: true},
	}), radiancefake.ImageModel)
	type inboxItem struct {
		ID        int64
		Status    string
		AppliedID *int64
	}
	decision := fmt.Sprintf("%s/inbox/%d/decision", dreamAPI, dreamProposal(t, f,
		`{"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef","styles":"documentary","avoid":"boats"}}`))
	p := apitest.ReadJSON[inboxItem](t, apitest.Request(t, f, "PUT", decision, `{"action":"dismiss"}`, nil, 200))
	if p.Status != "dismissed" {
		t.Fatalf("proposal was not dismissed: %+v", p)
	}
	apitest.Request(t, f, "DELETE", decision, "", nil, 200).Body.Close()
	p = apitest.ReadJSON[inboxItem](t, apitest.Request(t, f, "PUT", decision, `{"action":"accept"}`, nil, 200))
	if p.Status != "accepted" || p.AppliedID == nil {
		t.Fatalf("proposal was not installed: %+v", p)
	}
	project := fmt.Sprintf("%s/projects/%d", dreamAPI, *p.AppliedID)
	apitest.Request(t, f, "PUT", project, `{"name":"Stale","enabled":true,"version":5,"brief":{"description":"a moonlit reef"}}`, nil, 409).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/visit", "", nil, 200).Body.Close()
	visited := apitest.ReadJSON[struct{ Since *int64 }](t, apitest.Request(t, f, "POST", dreamAPI+"/visit", "", nil, 200))
	if visited.Since != nil {
		t.Fatal("views moments apart should be one visit")
	}
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":1}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitState(t, f, "quota_reached", "")
	found := dreamCards(t, f)
	if len(found) != 1 || !strings.Contains(found[0].Reason, "Reef") || found[0].ProjectID == nil {
		t.Fatalf("Dream did not schedule project work: %+v", found)
	}
	card := fmt.Sprintf("%s/cards/%d", dreamAPI, found[0].ID)
	result := apitest.ReadJSON[struct {
		Cards []struct{ ID int64 }
	}](t, apitest.Request(t, f, "GET", project+"/results", "", nil, 200))
	if len(result.Cards) != 1 || result.Cards[0].ID != found[0].ID {
		t.Fatalf("project sheet did not include its card: %+v", result)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitState(t, f, "quota_reached", "")
	apitest.Request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 409).Body.Close()
	for _, c := range dreamCards(t, f) {
		if c.ID != found[0].ID && c.ProjectID != nil {
			t.Fatalf("an enabled project took over the deck: %+v", c)
		}
	}
	apitest.Request(t, f, "PUT", card+"/verdict", `{"action":"dislike"}`, nil, 204).Body.Close()
	discarded := found[0].Jobs[0]
	listed := func(query string) []items.Media {
		return apitest.ReadJSON[struct{ Items []items.Media }](t, apitest.Request(t, f, "GET", "/api/media?discards=1&"+query, "", nil, 200)).Items
	}
	if got := listed("kind=image"); len(got) == 0 || got[0].ID != discarded.Media[0].ID || got[0].Discard != "" {
		t.Fatalf("Discards did not list the disliked card: %+v", got)
	}
	// The gallery's own search and filters narrow them, and its counts are theirs alone.
	for _, query := range []string{"kind=video", "q=nothingnamesthis", "model=nobody"} {
		if got := listed(query); len(got) != 0 {
			t.Errorf("Discards narrowed by %s listed %+v", query, got)
		}
	}
	if got := listed("model=" + discarded.Model); len(got) == 0 {
		t.Error("Discards narrowed by a model lost what it made")
	}
	facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters?discards=1&kind=image", "", nil, 200))
	if len(facets.Models) != 1 || facets.Models[0].Value != discarded.Model || facets.Models[0].Count != len(listed("kind=image")) {
		t.Errorf("Discards' filters should count only discards: %+v", facets.Models)
	}
	apitest.Request(t, f, "GET", "/api/gallery/export?discards=1", "", nil, 400).Body.Close()
	kept := dreamCards(t, f)[0].ID
	apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, kept), `{"action":"keep"}`, nil, 204).Body.Close()
	apitest.Request(t, f, "GET", dreamAPI+"/like-rates", "", nil, 200).Body.Close()
}
