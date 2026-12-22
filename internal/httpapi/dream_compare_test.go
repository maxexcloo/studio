package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestCompareRunVoteAndReuse(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"compare": {Enabled: true},
		"taste":   {Enabled: true},
	})
	me := readJSON[struct {
		ID             int64
		EnabledPlugins []string
		Version        string
	}](t, request(t, f, "GET", "/api/me", "", nil, 200))
	if me.ID == 0 || !slices.Equal(me.EnabledPlugins, []string{"compare", "library", "taste"}) || me.Version != "fixture" {
		t.Fatalf("plugin registry: %+v", me)
	}
	url := "/api/plugins/compare/comparisons"
	events := stream(t, f, "")
	input := fmt.Sprintf(`{"title":"Coral Study","prompt":"a coral garden","variants":[
		{"kind":"image","model":%[1]q,"settings":{"seed":7}},
		{"kind":"image","model":%[1]q,"settings":{"seed":8}}]}`, radiancefake.ImageModel)
	type submitted struct {
		ID     int64
		JobIDs []int64
	}
	started := readJSON[submitted](t, request(t, f, "POST", url, input, nil, 202))
	if len(started.JobIDs) != 2 {
		t.Fatalf("wrong batch: %+v", started)
	}
	path := url + "/" + strconv.FormatInt(started.ID, 10)
	eventOf(t, events, "job.done")
	eventOf(t, events, "job.done")
	type run struct {
		ID       int64
		Seed     *int64
		Status   string
		Variants []struct {
			Media []struct{ ID int64 }
		}
	}
	got := readJSON[run](t, request(t, f, "GET", path, "", nil, 200))
	if got.Status != "ready" || len(got.Variants) != 2 || len(got.Variants[1].Media) != 1 {
		t.Fatalf("incomplete comparison: %+v", got)
	}
	var seeds string
	if err := f.db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT group_concat(seed ORDER BY position) FROM comparison_variants WHERE comparison_id=?", got.ID).Scan(&seeds)
	}); err != nil || seeds != "7,8" || got.Seed != nil {
		t.Fatalf("variant seeds = %q, shared %v: %v", seeds, got.Seed, err)
	}
	liked := got.Variants[1].Media[0].ID
	ref := strconv.FormatInt(started.ID, 10)
	if made, err := f.db.Media(t.Context(), 1, liked); err != nil || made.Origin != "compare" || made.OriginRef != ref || setName(t, f, made.SetID) != "compare:" {
		t.Fatalf("a comparison's result should name it and share its run: %+v %v", made, err)
	}
	request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", liked), `{"verdict":"star"}`, nil, 200).Body.Close()
	request(t, f, "DELETE", fmt.Sprint("/api/media/", got.Variants[0].Media[0].ID), "", nil, 204).Body.Close()
	if got = readJSON[run](t, request(t, f, "GET", path, "", nil, 200)); len(got.Variants[0].Media) != 0 {
		t.Fatalf("comparison listed deleted media: %+v", got)
	}
	filtered := readJSON[struct{ Comparisons []run }](t, request(t, f, "GET", url+"?q=coral&verdict=star&kind=image&status=ready", "", nil, 200))
	if len(filtered.Comparisons) != 1 {
		t.Fatalf("comparison filters: %+v", filtered)
	}
	request(t, f, "GET", url+"?verdict=neutral", "", nil, 400).Body.Close()
	template := readJSON[struct {
		Variants []struct {
			Settings map[string]json.RawMessage
		}
	}](t, request(t, f, "GET", path+"/recreate", "", nil, 200))
	if len(template.Variants) != 2 || string(template.Variants[0].Settings["seed"]) != "7" {
		t.Fatalf("comparison template lost generation options: %+v", template)
	}
	appendInput := fmt.Sprintf(`{"variants":[{"label":"Detail","kind":"image","model":%q,"settings":{"seed":9}}]}`, radiancefake.ImageModel)
	appended := readJSON[submitted](t, request(t, f, "POST", path+"/variants", appendInput, nil, 202))
	if appended.ID != started.ID || len(appended.JobIDs) != 1 {
		t.Fatalf("variant did not join the comparison: %+v", appended)
	}
	eventOf(t, events, "job.done")
	found := readJSON[struct{ Comparisons []run }](t, request(t, f, "GET", fmt.Sprintf("%s?q=detail&media=%d&sort=most", url, liked), "", nil, 200))
	if len(found.Comparisons) != 1 || found.Comparisons[0].ID != started.ID {
		t.Fatalf("a result's comparison should be found by its media and a variant's label: %+v", found)
	}
	request(t, f, "DELETE", path, "", nil, 204).Body.Close()
	request(t, f, "POST", path+"/again", "", nil, 404).Body.Close()
	request(t, f, "POST", path+"/restore", "", nil, 204).Body.Close()
	rerun := readJSON[submitted](t, request(t, f, "POST", path+"/again", "", nil, 202))
	if rerun.ID == started.ID || len(rerun.JobIDs) != 3 {
		t.Fatalf("rerun should preserve the original: %+v", rerun)
	}
	for range rerun.JobIDs {
		eventOf(t, events, "job.done")
	}
	request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	paused := readJSON[submitted](t, request(t, f, "POST", path+"/again", "", nil, 202))
	cancelled := readJSON[[]store.Job](t, request(t, f, "POST", "/api/queue/cancel-waiting", "", nil, 200))
	if len(cancelled) != 3 || cancelled[0].Status != "cancelled" || cancelled[0].Retryable {
		t.Fatalf("comparison jobs should not be retryable: %+v", cancelled)
	}
	request(t, f, "POST", fmt.Sprint("/api/jobs/", cancelled[0].ID, "/retry"), "", nil, 409).Body.Close()
	variant := fmt.Sprintf("%s/%d/variants/%d/retry", url, paused.ID, 0)
	retried := readJSON[submitted](t, request(t, f, "POST", variant, "", nil, 202))
	again := readJSON[struct{ Variants []struct{ JobID int64 } }](t, request(t, f, "GET", fmt.Sprint(url, "/", paused.ID), "", nil, 200))
	if len(retried.JobIDs) != 1 || again.Variants[0].JobID != retried.JobIDs[0] {
		t.Fatalf("a retried variant should run again in its place: %+v %+v", retried, again)
	}
	request(t, f, "POST", variant, "", nil, 404).Body.Close()
}

// Pick Winner likes the winner in place of an earlier pick, and Dream learns from what the sides varied.
func TestComparePickWinnerTeachesDream(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"compare": {Enabled: true},
		"dream":   {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel}}},
		"taste":   {Enabled: true},
	})
	events := stream(t, f, "")
	input := fmt.Sprintf(`{"prompt":"a lighthouse","variants":[
		{"kind":"image","model":%[1]q,"settings":{"seed":7,"guidance":3}},
		{"kind":"image","model":%[1]q,"settings":{"seed":7,"guidance":5}}]}`, radiancefake.ImageModel)
	started := readJSON[struct{ ID int64 }](t, request(t, f, "POST", "/api/plugins/compare/comparisons", input, nil, 202))
	eventOf(t, events, "job.done")
	eventOf(t, events, "job.done")
	path := fmt.Sprint("/api/plugins/compare/comparisons/", started.ID)
	type run struct {
		WinnerID int64
		Variants []struct{ Media []store.Media }
	}
	got := readJSON[run](t, request(t, f, "GET", path, "", nil, 200))
	low, high := got.Variants[0].Media[0].ID, got.Variants[1].Media[0].ID
	verdicts := func() string {
		got = readJSON[run](t, request(t, f, "GET", path, "", nil, 200))
		return got.Variants[0].Media[0].Verdict + "," + got.Variants[1].Media[0].Verdict
	}
	request(t, f, "PUT", path+"/winner", fmt.Sprintf(`{"mediaId":%d}`, low), nil, 204).Body.Close()
	request(t, f, "PUT", path+"/winner", fmt.Sprintf(`{"mediaId":%d}`, high), nil, 204).Body.Close()
	if v := verdicts(); v != "neutral,star" || got.WinnerID != high {
		t.Fatalf("picking again should replace the earlier pick: %s, winner %d", v, got.WinnerID)
	}
	request(t, f, "PUT", path+"/winner", `{"mediaId":999999}`, nil, 404).Body.Close()
	learnt := readJSON[struct{ Learnt map[string]float64 }](t, request(t, f, "GET", dreamAPI+"/keep-rates", "", nil, 200)).Learnt
	cfg := "cfg:" + radiancefake.ImageModel + ":"
	if learnt[cfg+"5"] <= 0 || learnt[cfg+"3"] >= 0 {
		t.Fatalf("Dream should learn the picked guidance: %v", learnt)
	}
	request(t, f, "PUT", path+"/winner", `{"mediaId":null}`, nil, 204).Body.Close()
	if v := verdicts(); v != "neutral,neutral" || got.WinnerID != 0 {
		t.Fatalf("clearing the winner should take its like: %s, winner %d", v, got.WinnerID)
	}
}

// Dream runs where Settings › Defaults says until the Cloud limit is used up, then on Radiance.
func TestDreamFollowsWhereWorkRuns(t *testing.T) {
	t.Parallel()
	radiance := httptest.NewServer(radiancefake.New())
	defer radiance.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var args struct{ Model, Prompt string }
		if r.URL.Path != "/v1/images/generations" || json.NewDecoder(r.Body).Decode(&args) != nil ||
			args.Model != "grok-imagine-image" || args.Prompt == "" || r.Header.Get("Authorization") != "Bearer fixture" {
			http.Error(w, "bad gateway request", http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, png)
	}))
	defer upstream.Close()
	f := pluginStudio(t, radiance.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_DREAM_CLOUD", "daily-limit": 1}},
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel},
			"cloud-image-models": []string{"grok-imagine-image"}, "image-daily-limit": 2}},
		"taste": {Enabled: true},
	})
	events := stream(t, f, "")
	request(t, f, "PUT", "/api/admin/work", `{"dreamImageProvider":"cloud","dreamVideoProvider":"radiance"}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	// Both cards generate at once, so the second may still be finishing.
	cards := dreamCards(t, f)
	for deadline := time.Now().Add(5 * time.Second); len(cards) < 2 && time.Now().Before(deadline); cards = dreamCards(t, f) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(cards) != 2 || len(cards[1].Jobs) != 1 || cards[1].Jobs[0].Model != "grok-imagine-image" ||
		len(cards[0].Jobs) != 1 || cards[0].Jobs[0].Model != radiancefake.ImageModel {
		t.Fatalf("Dream should run on cloud, then on Radiance once the Cloud limit is used: %+v", cards)
	}
}

// An account without cloud models dreams on Radiance when Settings › Defaults says cloud.
func TestDreamFallsBackToRadianceWithoutCloudModels(t *testing.T) {
	t.Parallel()
	radiance := httptest.NewServer(radiancefake.New())
	defer radiance.Close()
	f := pluginStudio(t, radiance.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": radiance.URL, "api-key-env": "STUDIO_TEST_DREAM_CLOUD", "daily-limit": 1}},
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel},
			"cloud-image-models": []string{"grok-imagine-image"}, "image-daily-limit": 1}},
		"taste": {Enabled: true},
	})
	if _, err := f.db.SetPersonalFeatures(t.Context(), 1, map[string]bool{"cloudModels": true}); err != nil {
		t.Fatal(err)
	}
	events := stream(t, f, "")
	request(t, f, "PUT", "/api/admin/work", `{"dreamImageProvider":"cloud","dreamVideoProvider":"cloud"}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"compare": compare.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"compare": {Enabled: true},
		"dream":   {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel}, "image-daily-limit": 2}},
		"taste":   {Enabled: true},
	})
	type inboxItem struct {
		ID        int64
		Status    string
		AppliedID *int64
	}
	p := readJSON[inboxItem](t, request(t, f, "POST", dreamAPI+"/inbox", `{"draft":{
		"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef","styles":"documentary","avoid":"boats"}}}`, nil, 201))
	decision := fmt.Sprintf("%s/inbox/%d/decision", dreamAPI, p.ID)
	p = readJSON[inboxItem](t, request(t, f, "PUT", decision, `{"action":"dismiss"}`, nil, 200))
	if p.Status != "dismissed" {
		t.Fatalf("proposal was not dismissed: %+v", p)
	}
	request(t, f, "DELETE", decision, "", nil, 200).Body.Close()
	p = readJSON[inboxItem](t, request(t, f, "PUT", decision, `{"action":"accept"}`, nil, 200))
	if p.Status != "accepted" || p.AppliedID == nil {
		t.Fatalf("proposal was not installed: %+v", p)
	}
	project := fmt.Sprintf("%s/projects/%d", dreamAPI, *p.AppliedID)
	request(t, f, "PUT", project, `{"name":"Stale","enabled":true,"version":5,"brief":{"description":"a moonlit reef"}}`, nil, 409).Body.Close()
	request(t, f, "POST", dreamAPI+"/visit", "", nil, 200).Body.Close()
	visited := readJSON[struct{ Since *int64 }](t, request(t, f, "POST", dreamAPI+"/visit", "", nil, 200))
	if visited.Since != nil {
		t.Fatal("views moments apart should be one visit")
	}
	request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":1}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitState(t, f, "quota_reached", "")
	items := dreamCards(t, f)
	if len(items) != 1 || !strings.Contains(items[0].Reason, "Reef") || items[0].ProjectID == nil {
		t.Fatalf("Dream did not schedule project work: %+v", items)
	}
	card := fmt.Sprintf("%s/cards/%d", dreamAPI, items[0].ID)
	request(t, f, "PUT", card+"/notes", `{"text":"keep the glow"}`, nil, 204).Body.Close()
	result := readJSON[struct {
		Cards []struct{ Notes string }
	}](t, request(t, f, "GET", project+"/results", "", nil, 200))
	if len(result.Cards) != 1 || result.Cards[0].Notes != "keep the glow" {
		t.Fatalf("project sheet did not include notes: %+v", result)
	}
	request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitState(t, f, "quota_reached", "")
	request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 409).Body.Close()
	for _, c := range dreamCards(t, f) {
		if c.ID != items[0].ID && c.ProjectID != nil {
			t.Fatalf("an enabled project took over the deck: %+v", c)
		}
	}
	request(t, f, "PUT", card+"/verdict", `{"action":"dislike"}`, nil, 204).Body.Close()
	discards := readJSON[struct{ Results []struct{ Key string } }](t, request(t, f, "GET", dreamAPI+"/past?kind=image&choice=discarded", "", nil, 200))
	if len(discards.Results) == 0 || !strings.HasPrefix(discards.Results[0].Key, fmt.Sprintf("next:%020d:", items[0].ID)) {
		t.Fatalf("Past did not list the disliked card as discarded: %+v", discards)
	}
	kept := dreamCards(t, f)[0].ID
	request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, kept), `{"action":"keep"}`, nil, 204).Body.Close()
	request(t, f, "GET", dreamAPI+"/keep-rates", "", nil, 200).Body.Close()
}

// With no image model where Dream runs, only a change to Make Images is refused.
func TestDreamRefusesOnlyImagesWithoutImageModels(t *testing.T) {
	t.Parallel()
	radiance := httptest.NewServer(radiancefake.New())
	defer radiance.Close()
	f := pluginStudio(t, radiance.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": radiance.URL, "api-key-env": "STUDIO_TEST_DREAM_CLOUD", "daily-limit": 1}},
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel}, "image-daily-limit": 1}},
		"taste": {Enabled: true},
	})
	request(t, f, "PUT", dreamAPI+"/settings", `{"images":true}`, nil, 200).Body.Close()
	request(t, f, "PUT", "/api/admin/work", `{"dreamImageProvider":"cloud","dreamVideoProvider":"radiance"}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":30}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"images":true}`, nil, 400).Body.Close()
}
