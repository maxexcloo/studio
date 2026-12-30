package dream_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store/items"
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
			if reply, ok := ideastest.Reply(string(body)); ok {
				apitest.ChatReply(w, reply)
				return
			}
			if dreamWrites(body) {
				apitest.ChatReply(w, dreamIdea())
				return
			}
			apitest.ChatReply(w, content)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	return upstream.URL
}

// depthFixture runs Dream with the delays off and room for 60 unseen cards, with the policy given
// over that.
func depthFixture(t *testing.T, url string, limit int, vision string, policy ...map[string]any) apitest.Fixture {
	t.Helper()
	settings := map[string]any{"daily-limit-images": limit,
		"daily-limit-videos": 1, "unseen-limit": 60,
		"idle-minutes": 0}
	for _, p := range policy {
		maps.Copy(settings, p)
	}
	return apitest.UseInDream(t, apitest.PluginStudio(t, url, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: settings},
		"taste": {Enabled: true},
	}, func(s *plugin.Services) { s.Models.Vision = vision }), "fixture-image-a", "fixture-image-b", "fixture-video")
}

// dreamProposal puts a new project's suggestion in the Inbox, as Dream's batch would, and answers its ID.
func dreamProposal(t *testing.T, f apitest.Fixture, draft string) int64 {
	t.Helper()
	apitest.Exec(t, f, "INSERT INTO dream_proposals(account_id,body,created_at,title) VALUES (1,?,?,'Suggestion')", draft, time.Now().UnixMilli())
	return apitest.ReadJSON[struct{ Proposals []struct{ ID int64 } }](t, apitest.Request(t, f, "GET", dreamAPI+"/inbox", "", nil, 200)).Proposals[0].ID
}

func depthCards(t *testing.T, f apitest.Fixture, path string) []depthCard {
	t.Helper()
	return apitest.ReadJSON[struct{ Cards []depthCard }](t, apitest.Request(t, f, "GET", dreamAPI+path, "", nil, 200)).Cards
}

func mediaVerdict(t *testing.T, f apitest.Fixture, id int64) string {
	t.Helper()
	return apitest.ReadJSON[struct{ Verdict string }](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", id), "", nil, 200)).Verdict
}

func galleryIDs(t *testing.T, f apitest.Fixture) []int64 {
	t.Helper()
	var ids []int64
	for _, item := range apitest.ReadJSON[apitest.Pages[struct{ ID int64 }]](t, apitest.Request(t, f, "GET", "/api/media", "", nil, 200)).Items {
		ids = append(ids, item.ID)
	}
	return ids
}

// likedImage makes and likes an image for Dream to compare and revisit.
func likedImage(t *testing.T, f apitest.Fixture) int64 {
	t.Helper()
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image-a","request":{"prompt":"a lantern in fog"}}`, nil, 202))
	done := apitest.EventOf(t, events, "job.done")
	var result struct {
		ID      int64
		Results []struct{ ID int64 }
	}
	if json.Unmarshal(done.Data, &result) != nil || result.ID != job.ID || len(result.Results) != 1 {
		t.Fatalf("the liked image was not made: %s", done.Data)
	}
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", result.Results[0].ID), `{"verdict":"star"}`, nil, 200).Body.Close()
	return result.Results[0].ID
}

// waitState waits for Dream to say it is in a status, reading its state now and at each change it announces.
func waitState(t *testing.T, f apitest.Fixture, status, text string) {
	t.Helper()
	var state struct{ Status, Error string }
	reached := func() bool {
		state = apitest.ReadJSON[struct{ Status, Error string }](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
		return state.Status == status && strings.Contains(state.Error, text)
	}
	events := apitest.Stream(t, f, "")
	if reached() {
		return
	}
	defer func() {
		if t.Failed() {
			t.Logf("Dream stayed %s (%s), want %s (%s)", state.Status, state.Error, status, text)
		}
	}()
	apitest.Until(t, events, func(e apitest.Event) bool { return e.Kind == "dream.state" && reached() })
}

func TestDreamComparisonsHaveTheirOwnUnseenLimit(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 10, "", map[string]any{"unseen-limit": 1})
	likedImage(t, f)
	// The feed is full, and one comparison fits under its own limit of 20.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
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
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":50,"mixComparisons":50,"mixExisting":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "waiting", "Waiting on 1 Image to Judge")
	counts := func() (feed, comparisons int) {
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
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
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`DELETE FROM dream_cards WHERE source='explore'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	waitState(t, f, "waiting", "Waiting on 20 Comparisons to Judge")
	if feed, comparisons := counts(); feed != 0 || comparisons != 20 {
		t.Fatalf("comparisons should stop at their own limit: %d feed cards, %d comparisons", feed, comparisons)
	}
}

func TestDreamRatesEachMemberAndKeepsDiscards(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 2, "")
	liked := likedImage(t, f)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	cards := depthCards(t, f, "/cards")
	if len(cards) != 1 || cards[0].Members != 2 || cards[0].Source != "comparison" || cards[0].Question == "" ||
		cards[0].Axis != "model" || cards[0].SourceID == nil || *cards[0].SourceID != liked {
		t.Fatalf("expected a two-way model comparison with its Why: %+v", cards)
	}
	c := cards[0]
	a, b := c.Jobs[0].Media[0].ID, c.Jobs[1].Media[0].ID
	verdict := fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, c.ID)
	apitest.Request(t, f, "PUT", verdict, fmt.Sprintf(`{"action":"members","members":{"%d":"keep"}}`, a), nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", verdict, `{"action":"keep","reason":"taste"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", verdict, fmt.Sprintf(`{"action":"members","members":{"%d":"like","%d":"pass"},"reason":"taste"}`, a, b), nil, 204).Body.Close()
	if ids := galleryIDs(t, f); len(ids) != 2 || ids[0] != a {
		t.Fatalf("only the liked member should join the gallery: %v", ids)
	}
	if mediaVerdict(t, f, a) != "star" || mediaVerdict(t, f, b) != "hide" {
		t.Fatal("a Super Like and a Not My Taste pass should set the media verdicts")
	}
	learnt := apitest.ReadJSON[struct{ Learnt map[string]float64 }](t, apitest.Request(t, f, "GET", dreamAPI+"/like-rates", "", nil, 200)).Learnt
	if learnt["model:"+c.Jobs[0].Model] <= 0 || learnt["model:"+c.Jobs[1].Model] >= 0 {
		t.Fatalf("the answer should teach which model won: %v", learnt)
	}
	pending := unfinishedCards(t, f)
	if len(pending) != 1 || pending[0].Source != "love" || pending[0].SourceID == nil || *pending[0].SourceID != a {
		t.Fatalf("the liked member should grow a variation card: %+v", pending)
	}
	discards := func() []items.Media {
		return apitest.ReadJSON[struct{ Items []items.Media }](t, apitest.Request(t, f, "GET", "/api/media?kind=image&discards=1", "", nil, 200)).Items
	}
	if list := discards(); len(list) != 1 || list[0].ID != b || !list[0].Hidden {
		t.Fatalf("the passed member alone should list as discarded, ready to keep: %+v", list)
	}
	apitest.Request(t, f, "POST", fmt.Sprintf("%s/discarded/%d/accept", dreamAPI, b), "", nil, 204).Body.Close()
	if ids := galleryIDs(t, f); len(ids) != 3 || mediaVerdict(t, f, b) != "neutral" {
		t.Fatalf("accepting a discard should keep it and take back its dislike: %v", ids)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()
	if mediaVerdict(t, f, a) != "neutral" || len(galleryIDs(t, f)) != 1 {
		t.Fatal("undo should restore the verdicts and take the members back out of the gallery")
	}
	if e := apitest.ReadJSON[struct{ Learnt struct{ Samples int } }](t, apitest.Request(t, f, "GET", "/api/plugins/taste/profile", "", nil, 200)); e.Learnt.Samples != 1 {
		t.Fatalf("undo should leave only the gallery like, taking back the accepted discard's rating: %+v", e)
	}
	apitest.Request(t, f, "PUT", verdict, `{"action":"dislike","reason":"glitch"}`, nil, 204).Body.Close()
	if mediaVerdict(t, f, a) != "neutral" || mediaVerdict(t, f, b) != "neutral" {
		t.Fatal("a Glitch pass says nothing about taste")
	}
	deleted := apitest.ReadJSON[struct{ Deleted int }](t, apitest.Request(t, f, "DELETE", dreamAPI+"/discarded", "", nil, 200))
	if deleted.Deleted != 2 || len(discards()) != 0 {
		t.Fatalf("Delete All should remove both passed members: %+v", deleted)
	}
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", a), "", nil, 404).Body.Close()
}

// Undoing a like withdraws the remake and the continuation it started, which liking it again may start anew.
func TestUndoWithdrawsWhatTheLikeStarted(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 1, "")
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	c := depthCards(t, f, "/cards")[0]
	verdict := fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, c.ID)
	apitest.Request(t, f, "PUT", verdict, `{"action":"like"}`, nil, 204).Body.Close()
	for _, card := range []string{"'remaster','pending'", "'extend','ready'", "'remaster','decided'"} {
		apitest.Exec(t, f, `INSERT INTO dream_cards(account_id,format,kind,source,status,prompt,reason,created_at,source_id) VALUES (1,'single','video',`+card+`,'p','r',0,?)`, c.Jobs[0].Media[0].ID)
	}
	apitest.Request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()
	var left string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT group_concat(source||' '||status||' '||(source_id IS NOT NULL),', ' ORDER BY id) FROM dream_cards WHERE id!=?`, c.ID).Scan(&left)
	}); err != nil {
		t.Fatal(err)
	}
	if want := "love withdrawn 1, remaster withdrawn 0, extend withdrawn 0, remaster decided 1"; left != want {
		t.Errorf("undoing a like left %q, want %q", left, want)
	}
}

func TestDreamSettingsPolicyAndDelays(t *testing.T) {
	t.Parallel()
	url := dreamUpstream(t, "")
	// Each Studio stops once checked, so only one works at a time.
	f := depthFixture(t, url, 4, "", map[string]any{"unseen-limit": 1, "idle-minutes": 120})
	state := apitest.ReadJSON[struct {
		Settings struct {
			MixNew                                         int
			PauseAfterUnseenImages, PauseAfterUnseenVideos int
		}
	}](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
	if state.Settings.MixNew != 40 || state.Settings.PauseAfterUnseenImages != 500 || state.Settings.PauseAfterUnseenVideos != 250 {
		t.Fatalf("Dream should start from legacy's defaults: %+v", state)
	}
	for _, body := range []string{`{"bogus":1}`, `{"mixNew":90}`, `{"pauseAfterUnseenImages":5000}`, `{"targetLength":25}`, `{"videoSeconds":7}`} {
		apitest.Request(t, f, "PUT", dreamAPI+"/settings", body, nil, 400).Body.Close()
	}
	newOnly := `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`
	ownJob := func(f apitest.Fixture, account int64, origin, status string) {
		t.Helper()
		if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
			now := time.Now().UnixMilli()
			_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,origin,status,created_at,updated_at) VALUES (?,'image','fixture-image-a','{}',?,?,?,?)`, account, origin, status, now, now)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	other, err := f.DB.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	// Another account's non-Dream request holds Dream's idle delay too.
	ownJob(f, other.ID, "composer", "done")
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", newOnly, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "waiting", "Studio to Be Idle")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("the idle delay should hold Dream after another account's work: %+v", cards)
	}

	// Another account's Dream job does not hold Dream's idle delay.
	f.Stop()
	f = depthFixture(t, url, 4, "", map[string]any{"unseen-limit": 1, "idle-minutes": 120})
	other, err = f.DB.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	ownJob(f, other.ID, "dream", "done")
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", newOnly, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "waiting", "Waiting on 1 Image to Judge")
	if cards := depthCards(t, f, "/cards"); len(cards) != 1 || cards[0].Status != "ready" {
		t.Fatalf("another account's Dream job should not hold Dream: %+v", cards)
	}

	f.Stop()
	f = depthFixture(t, url, 4, "", map[string]any{"unseen-limit": 1})
	ownJob(f, 1, "composer", "queued")
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", newOnly, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE jobs SET status='done' WHERE account_id=1 AND origin!='dream'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", newOnly, nil, 200).Body.Close()
	waitState(t, f, "waiting", "Waiting on 1 Image to Judge")
	if cards := depthCards(t, f, "/cards"); len(cards) != 1 || cards[0].Status != "ready" {
		t.Fatalf("Dream should stop at the unseen limit: %+v", cards)
	}

	f.Stop()
	f = depthFixture(t, url, 4, "", map[string]any{"unseen-limit": 1, "override": "off"})
	locked := apitest.ReadJSON[struct {
		Paused              bool
		Locked              []string
		Settings, Effective struct {
			PauseAfterUnseenImages, PauseAfterUnseenVideos int
		}
	}](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
	if !locked.Paused || len(locked.Locked) != 1 ||
		locked.Settings.PauseAfterUnseenImages != 500 || locked.Effective.PauseAfterUnseenImages != 1 || locked.Effective.PauseAfterUnseenVideos != 1 {
		t.Fatalf("the override and unseen limit should apply when read, leaving the saved settings: %+v", locked)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "off", "")

	f.Stop()
	f = depthFixture(t, url, 4, "", map[string]any{"override": "on"})
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	waitState(t, f, "paused", "")
	if state := apitest.ReadJSON[struct {
		Paused bool
		Locked []string
	}](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200)); !state.Paused || len(state.Locked) != 0 {
		t.Fatalf("a pause should stop Dream under the override On, unlocked: %+v", state)
	}
}

func TestDreamMoreLikeThisAndVariations(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 6, "")
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":1,"videoLimit":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "quota_reached")
	first := depthCards(t, f, "/cards")[0]
	job := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", fmt.Sprintf("%s/cards/%d/variations", dreamAPI, first.ID), `{"count":2}`, nil, 202))
	var raw string
	var parent int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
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
	// Variations accepted the result, which existing work builds on only once it is liked.
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", parent), `{"verdict":"star"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":0,"mixExisting":100}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	second := depthCards(t, f, "/cards")[0]
	if second.ID == first.ID || second.Source != "revisit" && second.Source != "change" || second.SourceID == nil || *second.SourceID != first.Jobs[0].Media[0].ID {
		t.Fatalf("existing work should revisit or change the liked result: %+v", second)
	}
	apitest.Request(t, f, "POST", fmt.Sprintf("%s/cards/%d/more", dreamAPI, second.ID), `{}`, nil, 204).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/reset-limit", `{"kind":"image"}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	steered := depthCards(t, f, "/cards")
	likes, _ := steered[0].Inputs["likes"].([]any)
	hasBasis := false
	for _, l := range likes {
		if l == second.Prompt {
			hasBasis = true
			break
		}
	}
	if len(steered) != 1 || steered[0].Source != "steer" || steered[0].SourceID == nil ||
		*steered[0].SourceID != second.Jobs[0].Media[0].ID || steered[0].Prompt == "" || !hasBasis {
		t.Fatalf("More Like This should steer the next idea: %+v", steered)
	}
}

func TestDreamProjectLimitsChangesAndReview(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, `{"artifacts":9,"anatomy":9,"placement":9,"lettering":9,"sharpness":9,"composition":9,"adherence":9,"brief_score":3,"brief_note":"the reef is missing"}`), 3, "fixture-chat")
	created := apitest.ReadJSON[struct {
		ID, Version int64
		Favoured    bool
	}](t, apitest.Request(t, f, "POST", dreamAPI+"/projects", `{"name":"Reef","enabled":true,"favoured":true,"localTaste":true,
		"brief":{"description":"a moonlit reef"},"constraints":{"models":["fixture-image-b"],"resolutions":{"image":["640x480"]},"ranges":{"steps":{"max":4}}}}`, nil, 201))
	if !created.Favoured {
		t.Fatalf("the project lost its favour: %+v", created)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/projects", `{"name":"Bad","enabled":true,"brief":{"description":"x"},"constraints":{"aspects":["wide"]}}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":1}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	apitest.Until(t, events, func(e apitest.Event) bool {
		return e.Kind == "dream.card" && strings.Contains(string(e.Data), `"reviewed"`)
	})
	project := fmt.Sprintf("%s/projects/%d", dreamAPI, created.ID)
	results := depthCards(t, f, fmt.Sprintf("/projects/%d/results", created.ID))
	if len(results) != 1 || len(results[0].Jobs) != 1 || results[0].Jobs[0].Model != "fixture-image-b" ||
		len(results[0].Choices) != 1 || results[0].Choices[0].AIScore == nil || *results[0].Choices[0].AIScore != 3 {
		t.Fatalf("the project card should keep to its models and carry its review: %+v", results)
	}
	var raw string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT request FROM jobs WHERE id=?", results[0].Jobs[0].ID).Scan(&raw)
	}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(raw, `"size":"640x480"`) {
		t.Fatalf("the project card should use its resolution: %s", raw)
	}
	stats := apitest.ReadJSON[struct {
		Stats struct {
			Missed int
			Review *float64
			Share  float64
		}
	}](t, apitest.Request(t, f, "GET", project, "", nil, 200))
	if stats.Stats.Missed != 1 || stats.Stats.Review == nil || *stats.Stats.Review != 3 || stats.Stats.Share != 1 {
		t.Fatalf("the project stats should count the reviewed miss: %+v", stats)
	}
	apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, results[0].ID), `{"action":"like"}`, nil, 204).Body.Close()
	if mediaVerdict(t, f, results[0].Jobs[0].Media[0].ID) != "star" {
		t.Fatal("liking a card in a local-taste project should still like it in the gallery")
	}
	apitest.Request(t, f, "PUT", project, fmt.Sprintf(`{"name":"Reef","enabled":true,"version":%d,"brief":{"description":"a moonlit reef"}}`, created.Version), nil, 200).Body.Close()
	changes := apitest.ReadJSON[struct {
		Changes []struct {
			By       string
			Fields   []string
			Undoable bool
			Created  bool
		}
	}](t, apitest.Request(t, f, "GET", project+"/changes", "", nil, 200))
	if len(changes.Changes) != 2 || changes.Changes[0].By != "you" || !changes.Changes[0].Undoable || !changes.Changes[1].Created ||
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
	decision := fmt.Sprintf("%s/inbox/%d/decision", dreamAPI, dreamProposal(t, f, `{"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef"}}`))
	var p item
	apitest.Request(t, f, "PUT", decision, `{"action":"dismiss","reason":"`+strings.Repeat("x", 201)+`"}`, nil, 400).Body.Close()
	if p = apitest.ReadJSON[item](t, apitest.Request(t, f, "PUT", decision, `{"action":"dismiss","reason":"Not now"}`, nil, 200)); p.Reason != "Not now" {
		t.Fatalf("the decline reason was lost: %+v", p)
	}
	apitest.Request(t, f, "DELETE", decision, "", nil, 200).Body.Close()
	p = apitest.ReadJSON[item](t, apitest.Request(t, f, "PUT", decision, `{"action":"accept","draft":{"name":"Night Reef","enabled":true,"brief":{"description":"a moonlit reef"}}}`, nil, 200))
	named := apitest.ReadJSON[struct{ Name string }](t, apitest.Request(t, f, "GET", fmt.Sprintf("%s/projects/%d", dreamAPI, *p.AppliedID), "", nil, 200))
	if named.Name != "Night Reef" {
		t.Fatalf("accept should apply the person's edits: %+v", named)
	}
	dunes := dreamProposal(t, f, `{"name":"Dunes","enabled":true,"brief":{"description":"dunes at dusk"}}`)
	if cleared := apitest.ReadJSON[struct{ IDs []int64 }](t, apitest.Request(t, f, "POST", dreamAPI+"/inbox/clear", `{"reason":"Later"}`, nil, 200)); len(cleared.IDs) != 1 || cleared.IDs[0] != dunes {
		t.Fatalf("Clear should name the pending proposal it dismissed: %+v", cleared)
	}
}

func TestDreamFailsAnUnmakeableCardAlone(t *testing.T) {
	t.Parallel()
	// One image a day ends Dream's day on the card after the project's, so nothing follows it.
	f := depthFixture(t, dreamUpstream(t, ""), 1, "")
	apitest.Request(t, f, "POST", dreamAPI+"/projects", `{"name":"Reef","enabled":true,"brief":{"description":"a moonlit reef"},
		"constraints":{"models":["missing-model"]}}`, nil, 201).Body.Close()
	// Written while the project still had a model.
	apitest.Exec(t, f, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,provider,source,project_id)
		VALUES (1,'single',1,'image','pending','a moonlit reef','x',?,'radiance','project',(SELECT id FROM dream_projects))`, time.Now().UnixMilli())
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "quota_reached", "")
	cards, failed := depthCards(t, f, "/cards"), unfinishedCards(t, f)
	if len(cards) != 1 || len(failed) != 1 || failed[0].Status != "failed" || !strings.Contains(failed[0].Error, "project") || failed[0].ID > cards[0].ID {
		t.Fatalf("the project card should fail on its own and Dream move on: %+v, %+v", cards, failed)
	}
	if state := apitest.ReadJSON[struct{ Status string }](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200)); state.Status == "failed" {
		t.Fatal("an unmakeable card should not stop the account")
	}
}

func TestDreamFollowsTasteExclusionsAndSwitch(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 4, "")
	liked := likedImage(t, f)
	apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"dislikes":{"text":"","refs":[{"kind":"words","id":"lantern","never":true}]}}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":0,"mixExisting":100}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "waiting", "Nothing to Make From Your Mix")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("Dream revisited an excluded subject: %+v", cards)
	}
	apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"dislikes":{"text":"","refs":[]},"areas":["suggestions"]}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"targetLength":30}`, nil, 200).Body.Close()
	waitState(t, f, "waiting", "Nothing to Make From Your Mix")
	if cards := depthCards(t, f, "/cards"); len(cards) != 0 {
		t.Fatalf("with Dream's taste off, a gallery like should not start Dream work: %+v", cards)
	}
	apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"areas":["dream","suggestions"]}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"targetLength":20}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	cards := depthCards(t, f, "/cards")
	if len(cards) != 1 || cards[0].Source != "revisit" || cards[0].SourceID == nil || *cards[0].SourceID != liked {
		t.Fatalf("Dream should revisit the liked image again: %+v", cards)
	}
	apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"areas":["suggestions"]}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, cards[0].ID), `{"action":"like"}`, nil, 204).Body.Close()
	if mediaVerdict(t, f, cards[0].Jobs[0].Media[0].ID) != "star" {
		t.Fatal("with Dream's taste off, a Like should still like the item in the gallery")
	}
}

// A model the person's Taste marks never is left out of Dream's mix.
func TestDreamNeverUsesAModelTasteRulesOut(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 3, "")
	apitest.Request(t, f, "PATCH", "/api/plugins/taste/profile", `{"dislikes":{"text":"","refs":[{"kind":"models","id":"fixture-image-a","never":true}]}}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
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

// With one image left today and only a comparison to make, which needs two, the limit is why Dream waits.
func TestDreamWaitsForTomorrowWhereOnlyALargerCardIsLeft(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 1, "")
	likedImage(t, f)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitState(t, f, "quota_reached", "Daily Limit Reached")
}

// A project that names only models Dream no longer has says so, while one that still has one doesn't.
func TestDreamProjectSaysWhenNoAllowedModelIsLeft(t *testing.T) {
	t.Parallel()
	f := depthFixture(t, dreamUpstream(t, ""), 10, "")
	for name, models := range map[string]string{"Any": `[]`, "Clips": `["fixture-video","gone"]`, "Gone": `["gone"]`} {
		apitest.Request(t, f, "POST", dreamAPI+"/projects", `{"name":"`+name+`","enabled":true,"brief":{"description":"x"},"constraints":{"models":`+models+`}}`, nil, 201).Body.Close()
	}
	type listed struct {
		ID      int64
		Name    string
		NoModel bool
	}
	for _, p := range apitest.ReadJSON[struct{ Projects []listed }](t, apitest.Request(t, f, "GET", dreamAPI+"/projects", "", nil, 200)).Projects {
		one := apitest.ReadJSON[listed](t, apitest.Request(t, f, "GET", fmt.Sprintf("%s/projects/%d", dreamAPI, p.ID), "", nil, 200))
		if want := p.Name == "Gone"; p.NoModel != want || one.NoModel != want {
			t.Errorf("%s says no model is left: listed %t, read %t, want %t", p.Name, p.NoModel, one.NoModel, want)
		}
	}
}
