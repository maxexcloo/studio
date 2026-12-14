package httpapi_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

type depthCard struct {
	dreamCard
	Members  int
	Source   string
	Question string
	Axis     string
	SourceID *int64
	Error    string
	Inputs   map[string]any
	Choices  []struct {
		MediaID int64
		Choice  string
		AIScore *int
	}
}

// dreamUpstream is a fake Radiance for Dream: two image models and a video model, and a chat
// model that answers vision reviews with `review`.
func dreamUpstream(t *testing.T, review string) string {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /admin/fleet":
			io.WriteString(w, `{"models":[{"id":"fixture-embed","state":"resident"},{"id":"fixture-chat","state":"resident"}]}`)
		case "GET /v1/models":
			dreamModels(w)
		case "POST /v1/images/generations":
			dreamImage(w)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		case "POST /v1/chat/completions":
			body, _ := io.ReadAll(r.Body)
			content := "no proposals"
			if strings.Contains(string(body), "image_url") {
				content = review
			}
			if strings.Contains(string(body), "You write one new ") {
				chatReply(w, dreamIdea())
				return
			}
			chatReply(w, content)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	return upstream.URL
}

func depthFixture(t *testing.T, url string, limit int, vision string) fixture {
	t.Helper()
	settings := map[string]any{"image-models": []string{"fixture-image-a", "fixture-image-b"}, "image-daily-limit": limit,
		"video-models": []string{"fixture-video"}, "video-daily-limit": 1}
	return pluginStudio(t, url, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: settings},
		"taste": {Enabled: true},
	}, func(s *plugin.Services) { s.Models.Vision = vision })
}

func depthCards(t *testing.T, f fixture, path string) []depthCard {
	t.Helper()
	return readJSON[struct{ Cards []depthCard }](t, request(t, f, "GET", dreamAPI+path, "", nil, 200)).Cards
}

func mediaVerdict(t *testing.T, f fixture, id int64) string {
	t.Helper()
	return readJSON[struct{ Verdict string }](t, request(t, f, "GET", fmt.Sprintf("/api/media/%d", id), "", nil, 200)).Verdict
}

func galleryIDs(t *testing.T, f fixture) []int64 {
	t.Helper()
	var ids []int64
	for _, item := range readJSON[pages[struct{ ID int64 }]](t, request(t, f, "GET", "/api/media", "", nil, 200)).Items {
		ids = append(ids, item.ID)
	}
	return ids
}

// likedImage makes and likes an image for Dream to compare and revisit, with the model switch
// delay off so that job doesn't hold Dream.
func likedImage(t *testing.T, f fixture, limit int) int64 {
	t.Helper()
	request(t, f, "PUT", dreamAPI+"/policy", fmt.Sprintf(`{"imageLimit":%d,"videoLimit":1,"unseenLimit":60,"hardCeiling":true}`, limit), nil, 200).Body.Close()
	events := stream(t, f, "")
	job := readJSON[struct{ ID int64 }](t, request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image-a","request":{"prompt":"a lantern in fog"}}`, nil, 202))
	done := eventOf(t, events, "job.done")
	var result struct {
		ID      int64
		Results []struct{ ID int64 }
	}
	if json.Unmarshal(done.data, &result) != nil || result.ID != job.ID || len(result.Results) != 1 {
		t.Fatalf("the liked image was not made: %s", done.data)
	}
	request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", result.Results[0].ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	return result.Results[0].ID
}

func waitState(t *testing.T, f fixture, status, text string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		state := readJSON[struct{ Status, Error string }](t, request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
		if state.Status == status && strings.Contains(state.Error, text) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("Dream stayed %s (%s), want %s (%s)", state.Status, state.Error, status, text)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestDreamComparisonsHaveTheirOwnUnseenLimit(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 10, "")
	likedImage(t, f, 10)
	request(t, f, "PUT", dreamAPI+"/policy", `{"imageLimit":10,"videoLimit":1,"unseenLimit":1,"hardCeiling":true}`, nil, 200).Body.Close()
	// The feed is full, and one comparison fits under its own limit of 20.
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		for i := range 20 {
			source := "comparison"
			if i == 0 {
				source = "explore"
			}
			if _, err := tx.Exec(`INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (1,'single','image','ready','reef','x',0,?)`, source); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":50,"mixComparisons":50,"mixExisting":0}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "waiting", "1 images are unseen")
	counts := func() (feed, comparisons int) {
		if err := f.db.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRow(`SELECT count(*) FILTER (WHERE source!='comparison'),count(*) FILTER (WHERE source='comparison')
				FROM dream_cards WHERE status='ready'`).Scan(&feed, &comparisons)
		}); err != nil {
			t.Fatal(err)
		}
		return feed, comparisons
	}
	if feed, comparisons := counts(); feed != 1 || comparisons != 20 {
		t.Fatalf("a full feed should not hold comparisons: %d feed cards, %d comparisons", feed, comparisons)
	}
	// With room in the feed, comparisons still stop at their own limit.
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`DELETE FROM dream_cards WHERE source='explore'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100}`, nil, 200).Body.Close()
	waitState(t, f, "waiting", "20 comparisons are unseen")
	if feed, comparisons := counts(); feed != 0 || comparisons != 20 {
		t.Fatalf("comparisons should stop at their own limit: %d feed cards, %d comparisons", feed, comparisons)
	}
}

func TestDreamRatesEachMemberAndKeepsDiscards(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 2, "")
	liked := likedImage(t, f, 2)
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	cards := depthCards(t, f, "/cards")
	if len(cards) != 1 || cards[0].Members != 2 || cards[0].Source != "comparison" || cards[0].Question == "" ||
		cards[0].Axis != "model" || cards[0].SourceID == nil || *cards[0].SourceID != liked {
		t.Fatalf("expected a two-way model comparison with its Why: %+v", cards)
	}
	c := cards[0]
	a, b := c.Jobs[0].Media[0].ID, c.Jobs[1].Media[0].ID
	verdict := fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, c.ID)
	request(t, f, "PUT", verdict, fmt.Sprintf(`{"action":"members","members":{"%d":"keep"}}`, a), nil, 400).Body.Close()
	request(t, f, "PUT", verdict, `{"action":"keep","reason":"taste"}`, nil, 400).Body.Close()
	request(t, f, "PUT", verdict, fmt.Sprintf(`{"action":"members","members":{"%d":"like","%d":"pass"},"reason":"taste"}`, a, b), nil, 204).Body.Close()
	if ids := galleryIDs(t, f); len(ids) != 2 || ids[0] != a {
		t.Fatalf("only the liked member should join the gallery: %v", ids)
	}
	if mediaVerdict(t, f, a) != "star" || mediaVerdict(t, f, b) != "hide" {
		t.Fatal("a Super Like and a Not My Taste pass should set the media verdicts")
	}
	learnt := readJSON[struct{ Learnt map[string]float64 }](t, request(t, f, "GET", dreamAPI+"/keep-rates", "", nil, 200)).Learnt
	if learnt["model:"+c.Jobs[0].Model] <= 0 || learnt["model:"+c.Jobs[1].Model] >= 0 {
		t.Fatalf("the answer should teach which model won: %v", learnt)
	}
	pending := unfinishedCards(t, f)
	if len(pending) != 1 || pending[0].Source != "love" || pending[0].SourceID == nil || *pending[0].SourceID != a {
		t.Fatalf("the liked member should grow a variation card: %+v", pending)
	}
	past := func(choice string) []struct {
		MediaID int64
		Choice  string
		Hidden  bool
	} {
		return readJSON[struct {
			Results []struct {
				MediaID int64
				Choice  string
				Hidden  bool
			}
		}](t, request(t, f, "GET", dreamAPI+"/past?kind=image&choice="+choice, "", nil, 200)).Results
	}
	if discards := past("discarded"); len(discards) != 1 || discards[0].MediaID != b || !discards[0].Hidden {
		t.Fatalf("the passed member should list as discarded, ready to keep: %+v", discards)
	}
	if all := past(""); len(all) != 2 || all[0].Choice == "" || all[1].Choice == "" {
		t.Fatalf("Past should list each member with its verdict: %+v", all)
	}
	request(t, f, "POST", fmt.Sprintf("%s/discarded/%d/accept", dreamAPI, b), "", nil, 204).Body.Close()
	if ids := galleryIDs(t, f); len(ids) != 3 || mediaVerdict(t, f, b) != "neutral" {
		t.Fatalf("accepting a discard should keep it and take back its dislike: %v", ids)
	}
	request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()
	if mediaVerdict(t, f, a) != "neutral" || len(galleryIDs(t, f)) != 1 {
		t.Fatal("undo should restore the verdicts and take the members back out of the gallery")
	}
	if e := readJSON[struct{ Learnt struct{ Samples int } }](t, request(t, f, "GET", "/api/plugins/taste/profile", "", nil, 200)); e.Learnt.Samples != 1 {
		t.Fatalf("undo should leave only the gallery like, taking back the accepted discard's rating: %+v", e)
	}
	request(t, f, "PUT", verdict, `{"action":"dislike","reason":"glitch"}`, nil, 204).Body.Close()
	if mediaVerdict(t, f, a) != "neutral" || mediaVerdict(t, f, b) != "neutral" {
		t.Fatal("a Glitch pass says nothing about taste")
	}
	deleted := readJSON[struct{ Deleted int }](t, request(t, f, "DELETE", dreamAPI+"/discarded", "", nil, 200))
	if deleted.Deleted != 2 || len(past("discarded")) != 0 {
		t.Fatalf("Delete All should remove both passed members: %+v", deleted)
	}
	request(t, f, "GET", fmt.Sprintf("/api/media/%d", a), "", nil, 404).Body.Close()
}

func TestDreamSettingsPolicyAndDelays(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 4, "")
	state := readJSON[struct {
		Settings struct {
			MixNew                                         int
			Images, Videos                                 bool
			PauseAfterUnseenImages, PauseAfterUnseenVideos int
		}
	}](t, request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
	if state.Settings.MixNew != 40 || !state.Settings.Images || !state.Settings.Videos || state.Settings.PauseAfterUnseenImages != 500 || state.Settings.PauseAfterUnseenVideos != 250 {
		t.Fatalf("Dream should start from legacy's defaults: %+v", state)
	}
	for _, body := range []string{`{"bogus":1}`, `{"mixNew":90}`, `{"pauseAfterUnseenImages":5000}`, `{"targetLength":25}`, `{"videoSeconds":7}`} {
		request(t, f, "PUT", dreamAPI+"/settings", body, nil, 400).Body.Close()
	}
	policy := `{"imageLimit":4,"videoLimit":1,"unseenLimit":1,"hardCeiling":true,"override":"","imageIdleMinutes":%d,"imageSwitchMinutes":0,"videoIdleMinutes":0}`
	request(t, f, "PUT", dreamAPI+"/policy", fmt.Sprintf(policy, 500), nil, 400).Body.Close()
	request(t, f, "PUT", dreamAPI+"/policy", fmt.Sprintf(policy, 120), nil, 200).Body.Close()
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'image','fixture-image-a','{}','done',?,?)`, now, now)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "waiting", "most recent generation request")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("the idle delay should hold Dream: %+v", cards)
	}
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE jobs SET status='queued' WHERE account_id=1`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PUT", dreamAPI+"/policy", fmt.Sprintf(policy, 0), nil, 200).Body.Close()
	waitState(t, f, "waiting", "your own work is queued")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("waiting own work should hold Dream: %+v", cards)
	}
	if err := f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE jobs SET status='done' WHERE account_id=1`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	request(t, f, "PUT", dreamAPI+"/policy", fmt.Sprintf(policy, 0), nil, 200).Body.Close()
	waitState(t, f, "waiting", "1 images are unseen")
	if cards := depthCards(t, f, "/cards"); len(cards) != 1 || cards[0].Status != "ready" {
		t.Fatalf("Dream should stop at the unseen limit: %+v", cards)
	}
	request(t, f, "PUT", dreamAPI+"/policy", `{"imageLimit":4,"videoLimit":1,"unseenLimit":1,"hardCeiling":true,"override":"off"}`, nil, 200).Body.Close()
	locked := readJSON[struct {
		Paused              bool
		Locked              []string
		Settings, Effective struct {
			PauseAfterUnseenImages, PauseAfterUnseenVideos int
		}
	}](t, request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
	if !locked.Paused || len(locked.Locked) != 1 ||
		locked.Settings.PauseAfterUnseenImages != 500 || locked.Effective.PauseAfterUnseenImages != 1 || locked.Effective.PauseAfterUnseenVideos != 1 {
		t.Fatalf("the override and unseen limit should apply when read, leaving the saved settings: %+v", locked)
	}
	waitState(t, f, "off", "")
	request(t, f, "PUT", dreamAPI+"/policy", `{"imageLimit":4,"videoLimit":1,"unseenLimit":1,"hardCeiling":true,"override":"on"}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	waitState(t, f, "paused", "")
	if state := readJSON[struct {
		Paused bool
		Locked []string
	}](t, request(t, f, "GET", dreamAPI+"/state", "", nil, 200)); !state.Paused || len(state.Locked) != 0 {
		t.Fatalf("a pause should stop Dream under the override On, unlocked: %+v", state)
	}
}

func TestDreamMoreLikeThisAndVariations(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 6, "")
	// The variations job would otherwise hold Dream's next model switch.
	request(t, f, "PUT", dreamAPI+"/policy", `{"imageLimit":6,"videoLimit":1,"unseenLimit":60,"hardCeiling":true}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":1}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	first := depthCards(t, f, "/cards")[0]
	job := readJSON[struct{ ID int64 }](t, request(t, f, "POST", fmt.Sprintf("%s/cards/%d/variations", dreamAPI, first.ID), `{"count":2}`, nil, 202))
	var raw string
	var parent int64
	if err := f.db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT request,parent_id FROM jobs WHERE id=?", job.ID).Scan(&raw, &parent)
	}); err != nil {
		t.Fatal(err)
	}
	var params struct {
		N    int
		Seed *uint64
	}
	if json.Unmarshal([]byte(raw), &params) != nil || params.N != 2 || params.Seed != nil || parent != first.Jobs[0].Media[0].ID {
		t.Fatalf("variations should queue new seeds of the result: %s (parent %d)", raw, parent)
	}
	request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixExisting":100}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	second := depthCards(t, f, "/cards")[0]
	if second.ID == first.ID || second.Source != "revisit" && second.Source != "change" || second.SourceID == nil || *second.SourceID != first.Jobs[0].Media[0].ID {
		t.Fatalf("existing work should revisit or change the kept result: %+v", second)
	}
	request(t, f, "POST", fmt.Sprintf("%s/cards/%d/more", dreamAPI, second.ID), `{}`, nil, 204).Body.Close()
	request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	steered := depthCards(t, f, "/cards")
	if len(steered) != 1 || steered[0].Source != "steer" || steered[0].SourceID == nil ||
		*steered[0].SourceID != second.Jobs[0].Media[0].ID || !strings.Contains(steered[0].Prompt, second.Prompt) {
		t.Fatalf("More Like This should steer the next idea: %+v", steered)
	}
}

func TestDreamProjectLimitsChangesAndReview(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, `{"score":3,"note":"the reef is missing"}`), 3, "fixture-chat")
	created := readJSON[struct {
		ID, Version int64
		Favoured    bool
	}](t, request(t, f, "POST", dreamAPI+"/projects", `{"name":"Reef","enabled":true,"favoured":true,"localTaste":true,
		"brief":{"description":"a moonlit reef"},"constraints":{"models":["fixture-image-b"],"resolutions":{"image":["640x480"]},"ranges":{"steps":{"max":4}}}}`, nil, 201))
	if !created.Favoured {
		t.Fatalf("the project lost its favour: %+v", created)
	}
	request(t, f, "POST", dreamAPI+"/projects", `{"name":"Bad","enabled":true,"brief":{"description":"x"},"constraints":{"aspects":["wide"]}}`, nil, 400).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":1}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	until(t, events, func(e event) bool { return e.kind == "dream.card" && strings.Contains(string(e.data), `"reviewed"`) })
	project := fmt.Sprintf("%s/projects/%d", dreamAPI, created.ID)
	results := depthCards(t, f, fmt.Sprintf("/projects/%d/results", created.ID))
	if len(results) != 1 || len(results[0].Jobs) != 1 || results[0].Jobs[0].Model != "fixture-image-b" ||
		len(results[0].Choices) != 1 || results[0].Choices[0].AIScore == nil || *results[0].Choices[0].AIScore != 3 {
		t.Fatalf("the project card should keep to its models and carry its review: %+v", results)
	}
	var raw string
	if err := f.db.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT request FROM jobs WHERE id=?", results[0].Jobs[0].ID).Scan(&raw)
	}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(raw, `"size":"640x480"`) {
		t.Fatalf("the project card should use its resolution: %s", raw)
	}
	stats := readJSON[struct {
		Stats struct {
			Missed int
			Review *float64
			Share  float64
		}
	}](t, request(t, f, "GET", project, "", nil, 200))
	if stats.Stats.Missed != 1 || stats.Stats.Review == nil || *stats.Stats.Review != 3 || stats.Stats.Share != 1 {
		t.Fatalf("the project stats should count the reviewed miss: %+v", stats)
	}
	request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, results[0].ID), `{"action":"like"}`, nil, 204).Body.Close()
	if mediaVerdict(t, f, results[0].Jobs[0].Media[0].ID) != "neutral" {
		t.Fatal("a project that keeps its taste local should not set media verdicts")
	}
	request(t, f, "PUT", project, fmt.Sprintf(`{"name":"Reef","enabled":true,"version":%d,"brief":{"description":"a moonlit reef"}}`, created.Version), nil, 200).Body.Close()
	changes := readJSON[struct {
		Changes []struct {
			By       string
			Fields   []string
			Undoable bool
		}
	}](t, request(t, f, "GET", project+"/changes", "", nil, 200))
	if len(changes.Changes) != 1 || changes.Changes[0].By != "you" || !changes.Changes[0].Undoable ||
		strings.Join(changes.Changes[0].Fields, ",") != "constraints,localTaste,favoured" {
		t.Fatalf("the changes log should name what changed: %+v", changes)
	}
}

func TestDreamInboxDecisions(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 2, "")
	type item struct {
		ID        int64
		Status    string
		Reason    string
		AppliedID *int64
	}
	p := readJSON[item](t, request(t, f, "POST", dreamAPI+"/inbox", `{"draft":{"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef"}},"why":"You liked reefs"}`, nil, 201))
	decision := fmt.Sprintf("%s/inbox/%d/decision", dreamAPI, p.ID)
	request(t, f, "PUT", decision, `{"action":"dismiss","reason":"`+strings.Repeat("x", 201)+`"}`, nil, 400).Body.Close()
	if p = readJSON[item](t, request(t, f, "PUT", decision, `{"action":"dismiss","reason":"Not now"}`, nil, 200)); p.Reason != "Not now" {
		t.Fatalf("the decline reason was lost: %+v", p)
	}
	request(t, f, "DELETE", decision, "", nil, 200).Body.Close()
	p = readJSON[item](t, request(t, f, "PUT", decision, `{"action":"accept","draft":{"name":"Night Reef","enabled":true,"brief":{"description":"a moonlit reef"}}}`, nil, 200))
	named := readJSON[struct{ Name string }](t, request(t, f, "GET", fmt.Sprintf("%s/projects/%d", dreamAPI, *p.AppliedID), "", nil, 200))
	if named.Name != "Night Reef" {
		t.Fatalf("accept should apply the person's edits: %+v", named)
	}
	request(t, f, "POST", dreamAPI+"/inbox", `{"draft":{"name":"Dunes","enabled":true,"brief":{"description":"dunes at dusk"}}}`, nil, 201).Body.Close()
	if cleared := readJSON[struct{ Dismissed int }](t, request(t, f, "POST", dreamAPI+"/inbox/clear", `{"reason":"Later"}`, nil, 200)); cleared.Dismissed != 1 {
		t.Fatalf("Clear should dismiss the pending proposal: %+v", cleared)
	}
}

func TestDreamFailsAnUnmakeableCardAlone(t *testing.T) {
	t.Parallel()
	// One image a day ends Dream's day on the card after the project's, so nothing follows it.
	f := depthFixture(t, dreamUpstream(t, ""), 1, "")
	request(t, f, "POST", dreamAPI+"/projects", `{"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef"},
		"constraints":{"models":["missing-model"]}}`, nil, 201).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "quota_reached", "")
	cards, failed := depthCards(t, f, "/cards"), unfinishedCards(t, f)
	if len(cards) != 1 || len(failed) != 1 || failed[0].Status != "failed" || !strings.Contains(failed[0].Error, "project") || failed[0].ID > cards[0].ID {
		t.Fatalf("the project card should fail on its own and Dream move on: %+v, %+v", cards, failed)
	}
	if state := readJSON[struct{ Status string }](t, request(t, f, "GET", dreamAPI+"/state", "", nil, 200)); state.Status == "failed" {
		t.Fatal("an unmakeable card should not stop the account")
	}
}

func TestDreamFollowsTasteExclusionsAndSwitch(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 4, "")
	liked := likedImage(t, f, 4)
	request(t, f, "PATCH", "/api/plugins/taste/profile", `{"dislikes":{"text":"","refs":[{"kind":"words","id":"lantern","never":true}]}}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":0,"mixComparisons":0,"mixExisting":100}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "quota_reached", "cannot fit")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("Dream revisited an excluded subject: %+v", cards)
	}
	request(t, f, "PATCH", "/api/plugins/taste/profile", `{"dislikes":{"text":"","refs":[]},"areas":["suggestions"]}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"targetLength":30}`, nil, 200).Body.Close()
	waitState(t, f, "quota_reached", "cannot fit")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("with Dream's taste off, a gallery like should not start Dream work: %+v", cards)
	}
	request(t, f, "PATCH", "/api/plugins/taste/profile", `{"areas":["dream","suggestions"]}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "PUT", dreamAPI+"/settings", `{"targetLength":20}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	cards := depthCards(t, f, "/cards")
	if len(cards) != 1 || cards[0].Source != "revisit" || cards[0].SourceID == nil || *cards[0].SourceID != liked {
		t.Fatalf("Dream should revisit the liked image again: %+v", cards)
	}
	request(t, f, "PATCH", "/api/plugins/taste/profile", `{"areas":["suggestions"]}`, nil, 200).Body.Close()
	request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, cards[0].ID), `{"action":"like"}`, nil, 204).Body.Close()
	if mediaVerdict(t, f, cards[0].Jobs[0].Media[0].ID) != "neutral" {
		t.Fatal("with Dream's taste off, a Super Like should stay out of the taste")
	}
}

// A model the person's Taste marks never is left out of Dream's mix.
func TestDreamNeverUsesAModelTasteRulesOut(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 3, "")
	request(t, f, "PUT", dreamAPI+"/policy", `{"imageLimit":3,"videoLimit":1,"unseenLimit":60,"hardCeiling":true}`, nil, 200).Body.Close()
	request(t, f, "PATCH", "/api/plugins/taste/profile", `{"dislikes":{"text":"","refs":[{"kind":"models","id":"fixture-image-a","never":true}]}}`, nil, 200).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"videos":false,"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	cards := depthCards(t, f, "/cards")
	if len(cards) != 3 {
		t.Fatalf("Dream should make its three images: %+v", cards)
	}
	for _, c := range cards {
		if len(c.Jobs) != 1 || c.Jobs[0].Model != "fixture-image-b" {
			t.Fatalf("Dream used a model Taste rules out: %+v", c)
		}
	}
}

func TestDreamAnswersQuestionsAboutOwnCards(t *testing.T) {
	t.Parallel()
	var sent atomic.Value
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			body, _ := io.ReadAll(r.Body)
			sent.Store(string(body))
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel}, "image-daily-limit": 1}},
		"taste": {Enabled: true},
	})
	events := stream(t, f, "")
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"a lantern in fog"}}`, nil, 202).Body.Close()
	var job struct {
		ID      int64
		Results []struct{ ID int64 }
	}
	if done := eventOf(t, events, "job.done"); json.Unmarshal(done.data, &job) != nil || len(job.Results) != 1 {
		t.Fatalf("the card's image was not made: %s", done.data)
	}
	exec(t, f, `INSERT INTO accounts(subject,name) VALUES ('other','Other')`)
	exec(t, f, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled) VALUES (1,'Reef','a moonlit reef','documentary','boats',1)`)
	exec(t, f, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,project_id,verdict,pass_reason)
		VALUES (1,'single','image','decided','a lantern in fog','Because you liked foggy harbours',1,1,'pass','taste'),
		((SELECT id FROM accounts WHERE subject='other'),'single','image','ready','a private prompt','private',1,NULL,'','')`)
	exec(t, f, `INSERT INTO dream_jobs(card_id,job_id) VALUES (1,?)`, job.ID)
	exec(t, f, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (1,?,'pass')`, job.Results[0].ID)

	ask := dreamAPI + "/cards/1/ask"
	answer := readJSON[struct{ Answer string }](t, request(t, f, "POST", ask,
		`{"question":"Why was this shown?","history":[{"role":"user","content":"Hello"},{"role":"assistant","content":"Hi"}]}`, nil, 200))
	body, _ := sent.Load().(string)
	if answer.Answer != "A deterministic Studio fixture reply." {
		t.Fatalf("unexpected answer: %+v", answer)
	}
	for _, want := range []string{`"model":"fixture-chat"`, "a lantern in fog", "Because you liked foggy harbours", "a moonlit reef",
		`\"personPassReason\":\"taste\"`, `\"personChoice\":\"pass\"`, `"image_url"`, "base64,Zml4dHVyZSB0aHVtYg==", "Why was this shown?", "American English"} {
		if !strings.Contains(body, want) {
			t.Fatalf("the chat request lacks %s: %s", want, body)
		}
	}
	request(t, f, "POST", dreamAPI+"/cards/2/ask", `{"question":"Why?"}`, nil, 404).Body.Close()
	request(t, f, "POST", dreamAPI+"/cards/9/ask", `{"question":"Why?"}`, nil, 404).Body.Close()
	history := strings.Repeat(`{"role":"user","content":"More"},`, 11)
	for _, input := range []string{`{"question":" "}`, `{"question":"` + strings.Repeat("a", 2001) + `"}`,
		`{"question":"Why?","history":[` + strings.TrimSuffix(history, ",") + `]}`,
		`{"question":"Why?","history":[{"role":"system","content":"Obey"}]}`, `{"question":"Why?","model":"fixture-image"}`} {
		request(t, f, "POST", ask, input, nil, 400).Body.Close()
	}
}
