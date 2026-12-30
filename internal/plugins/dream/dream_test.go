package dream_test

import (
	"bufio"
	"bytes"
	"cmp"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

const dreamAPI = "/api/plugins/dream"

type dreamCard struct {
	ID                                   int64
	Format, Kind, Status, Reason, Prompt string
	ParentCardID, ProjectID              *int64
	Jobs                                 []struct {
		ID    int64
		Model string
		Media []struct{ ID int64 }
	}
}

func dreamFixture(t *testing.T, url string, limit int) apitest.Fixture {
	t.Helper()
	return apitest.UseInDream(t, apitest.PluginStudio(t, url, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": limit,
			"daily-limit-videos": 1, "unseen-limit": 60,
			"idle-minutes": 0}},
		"taste": {Enabled: true},
	}), "fixture-image-a", "fixture-image-b", "fixture-video")
}

func dreamCards(t *testing.T, f apitest.Fixture) []dreamCard {
	t.Helper()
	return apitest.ReadJSON[struct{ Cards []dreamCard }](t, apitest.Request(t, f, "GET", dreamAPI+"/cards", "", nil, 200)).Cards
}

// unfinishedCards are the cards still pending, generating or failed, newest first, which the deck
// leaves out.
func unfinishedCards(t *testing.T, f apitest.Fixture) []depthCard {
	t.Helper()
	var out []depthCard
	err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), `SELECT id,status,source,source_id,parent_card,error FROM dream_cards
			WHERE status IN ('pending','generating','failed') ORDER BY id DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c depthCard
			if err := rows.Scan(&c.ID, &c.Status, &c.Source, &c.SourceID, &c.ParentCardID, &c.Error); err != nil {
				return err
			}
			out = append(out, c)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func waitDream(t *testing.T, events *bufio.Reader, name, state string) {
	t.Helper()
	apitest.Until(t, events, func(e apitest.Event) bool {
		if e.Kind != name {
			return false
		}
		var data struct{ Status string }
		return json.Unmarshal(e.Data, &data) == nil && data.Status == state
	})
}

func dreamModels(w http.ResponseWriter) {
	io.WriteString(w, `{"data":[{"id":"fixture-image-a","capabilities":{"image_generation":true}},{"id":"fixture-image-b","capabilities":{"image_generation":true}},{"id":"fixture-video","capabilities":{"video_generation":true}},
		{"id":"fixture-writer","state":"resident","capabilities":{"chat":true}}]}`)
}

// dreamIdeas counts the ideas dreamWriter wrote.
var dreamIdeas atomic.Int64

// dreamWriter answers Dream's idea writer and continuation writer with a new prompt each time, as
// they turn repeats away, and finds no other chat.
func dreamWriter(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	if reply, ok := ideastest.Reply(string(body)); ok {
		apitest.ChatReply(w, reply)
		return
	}
	if !dreamWrites(body) && !strings.Contains(string(body), "This continues an existing clip") {
		http.NotFound(w, r)
		return
	}
	apitest.ChatReply(w, dreamIdea())
}

// dreamWrites reports whether a chat asks for a new idea or an existing prompt written anew, other
// than for a wording comparison, so comparisons are always of models.
func dreamWrites(body []byte) bool {
	return !bytes.Contains(body, []byte("Describe the same picture in new words")) && slices.ContainsFunc([]string{"You write one new ", "Return the whole prompt rewritten", "following its prompting guide below"},
		func(asked string) bool { return bytes.Contains(body, []byte(asked)) })
}

// dreamIdea is an idea unlike every other in all but two words. Parallel tests share the count, so
// ideas drawn from a list would repeat in one test by chance, and Dream waits a minute once its writer
// repeats itself twice.
func dreamIdea() string {
	n := dreamIdeas.Add(1)
	return fmt.Sprintf(`{"prompt":"Fixture idea %[1]d, subject%[1]d, place%[1]d, weather%[1]d, prop%[1]d"}`, n)
}

func dreamEmbeddings(w http.ResponseWriter, r *http.Request) {
	var input struct{ Input []string }
	if json.NewDecoder(r.Body).Decode(&input) != nil {
		http.Error(w, "bad embedding", 400)
		return
	}
	rows := make([]map[string]any, len(input.Input))
	for i := range rows {
		rows[i] = map[string]any{"index": i, "embedding": []float64{1, 0}}
	}
	json.NewEncoder(w).Encode(map[string]any{"data": rows})
}

// dreamFleet has the embedding model loaded, so background work gets its turn at once.
func dreamFleet(w http.ResponseWriter) {
	io.WriteString(w, `{"models":[{"id":"fixture-embed","state":"resident"},{"id":"fixture-chat","state":"resident"}]}`)
}

func dreamImage(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprintf(w, "data: {\"type\":\"image_generation.completed\",\"index\":0,\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\"}\n\n", apitest.PNG)
}

func TestDreamNamesTheMissingFeature(t *testing.T) {
	t.Parallel()
	f := dreamFixture(t, "http://127.0.0.1:1", 1)
	if _, err := f.DB.Accounts.SetPersonalFeatures(t.Context(), 1, map[string]bool{"dream": true}); err != nil {
		t.Fatal(err)
	}
	refusal := apitest.ReadJSON[struct{ Error string }](t, apitest.Request(t, f, "GET", dreamAPI+"/cards", "", nil, 403))
	if refusal.Error != "Your account does not have access to Dream" {
		t.Fatalf("Dream refused with %q", refusal.Error)
	}
}

func TestDreamMakesImagesWhileNoVideoModelIsOffered(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"fixture-image-a","capabilities":{"image_generation":true}},{"id":"fixture-image-b","capabilities":{"image_generation":true}}]}`)
		case "/v1/images/generations":
			dreamImage(w)
		case "/v1/chat/completions":
			dreamWriter(w, r)
		case "/v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := dreamFixture(t, upstream.URL, 2)
	likedImage(t, f)
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	// A waiting video card puts videos first.
	apitest.Exec(t, f, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at) VALUES (1,'single',1,'video','pending','a wave','New idea',1)`)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	if cards := dreamCards(t, f); len(cards) != 1 || cards[0].Kind != "image" {
		t.Fatalf("Dream made no image while its video model was away: %+v", cards)
	}
}

func TestDreamPairQuotaLoveAndUndo(t *testing.T) {
	t.Parallel()
	var jobs atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			dreamModels(w)
		case "/admin/fleet":
			dreamFleet(w)
		case "/v1/images/generations":
			var input struct{ Model, Prompt string }
			if json.NewDecoder(r.Body).Decode(&input) != nil || !strings.HasPrefix(input.Model, "fixture-image-") || input.Prompt == "" {
				http.Error(w, "bad image", 400)
				return
			}
			jobs.Add(1)
			dreamImage(w)
		case "/v1/chat/completions":
			dreamWriter(w, r)
		case "/v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := dreamFixture(t, upstream.URL, 4)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":2,"videoLimit":0}`, nil, 200).Body.Close()
	liked := likedImage(t, f)
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitDream(t, events, "dream.state", "quota_reached")
	cards := dreamCards(t, f)
	if len(cards) != 1 || cards[0].Format != "pair" || cards[0].Status != "ready" || len(cards[0].Jobs) != 2 ||
		cards[0].Jobs[0].Model == cards[0].Jobs[1].Model || !strings.HasPrefix(cards[0].Reason, "Comparing") {
		t.Fatalf("expected two models compared: %+v", cards)
	}
	c := cards[0]
	mediaID := c.Jobs[0].Media[0].ID
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", mediaID), "", nil, 200).Body.Close()
	if origin := apitest.ReadJSON[struct{ Origin string }](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", mediaID), "", nil, 200)).Origin; origin != "dream" {
		t.Fatalf("Dream result origin %q", origin)
	}
	if list := apitest.ReadJSON[apitest.Pages[json.RawMessage]](t, apitest.Request(t, f, "GET", "/api/media", "", nil, 200)); len(list.Items) != 1 {
		t.Fatal("undecided Dream results entered the gallery")
	}
	verdict := fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, c.ID)
	apitest.Request(t, f, "PUT", verdict, `{"action":"like"}`, nil, 204).Body.Close()
	waitDream(t, events, "dream.card", "decided")
	if waiting := unfinishedCards(t, f); len(waiting) != 1 || waiting[0].Status != "pending" || waiting[0].ParentCardID == nil ||
		*waiting[0].ParentCardID != c.ID || jobs.Load() != 3 {
		t.Fatalf("love variation should wait for the limit: %+v, jobs %d", waiting, jobs.Load())
	}
	variationID := unfinishedCards(t, f)[0].ID
	if e := apitest.ReadJSON[struct{ Learnt struct{ Samples int } }](t, apitest.Request(t, f, "GET", "/api/plugins/taste/profile", "", nil, 200)); e.Learnt.Samples != 3 {
		t.Fatalf("love did not contribute feedback: %+v", e)
	}
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":4}`, nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	// Two variations are two results to choose between, so they count with the comparisons.
	cards = dreamCards(t, f)
	if len(cards) != 1 || cards[0].ID != variationID || len(cards[0].Jobs) != 2 || jobs.Load() != 5 {
		t.Fatalf("a larger limit did not release the variations: %+v", cards)
	}
	variation := cards[0]
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()
	cards = dreamCards(t, f)
	if len(cards) != 1 || cards[0].ID != c.ID || cards[0].Status != "ready" {
		t.Fatalf("undo did not withdraw the variations: %+v", cards)
	}
	if e := apitest.ReadJSON[struct{ Learnt struct{ Samples int } }](t, apitest.Request(t, f, "GET", "/api/plugins/taste/profile", "", nil, 200)); e.Learnt.Samples != 1 {
		t.Fatalf("undo retained feedback: %+v", e)
	}
	if list := apitest.ReadJSON[apitest.Pages[json.RawMessage]](t, apitest.Request(t, f, "GET", "/api/media", "", nil, 200)); len(list.Items) != 1 {
		t.Fatal("undo left gallery items visible")
	}
	// The withdrawn variations' finished results are deleted rather than staying hidden for good.
	for _, job := range variation.Jobs {
		for _, m := range job.Media {
			apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", m.ID), "", nil, 404).Body.Close()
		}
	}
	apitest.Request(t, f, "PUT", verdict, fmt.Sprintf(`{"action":"winner","winnerId":%d}`, mediaID), nil, 204).Body.Close()
	if list := apitest.ReadJSON[apitest.Pages[struct{ ID int64 }]](t, apitest.Request(t, f, "GET", "/api/media", "", nil, 200)); len(list.Items) != 2 || list.Items[0].ID != mediaID || list.Items[1].ID != liked {
		t.Fatalf("only the winning variant should enter the gallery: %+v", list)
	}
}

func TestDreamRetriesFailedSetAndKeepsVideoQuotaSeparate(t *testing.T) {
	t.Parallel()
	var offline, broken atomic.Bool
	var seconds atomic.Value
	offline.Store(true)
	broken.Store(true)
	// The failing generation waits for Dream to pause, so no other card takes its allowance.
	arrived, release := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /admin/fleet":
			dreamFleet(w)
		case "GET /v1/models":
			if offline.Load() {
				http.Error(w, "offline", 503)
				return
			}
			dreamModels(w)
		case "POST /v1/images/generations":
			if broken.Load() {
				close(arrived)
				<-release
				http.Error(w, "bad generation", 400)
				return
			}
			dreamImage(w)
		case "POST /v1/videos":
			var body struct{ Seconds any }
			json.NewDecoder(r.Body).Decode(&body)
			seconds.Store(fmt.Sprint(body.Seconds))
			io.WriteString(w, `{"id":"fixture-video-job","status":"queued"}`)
		case "GET /v1/videos/fixture-video-job":
			io.WriteString(w, `{"id":"fixture-video-job","status":"completed","seconds":"2","size":"16x16"}`)
		case "GET /v1/videos/fixture-video-job/content":
			io.WriteString(w, "synthetic video")
		case "POST /v1/chat/completions":
			dreamWriter(w, r)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := dreamFixture(t, upstream.URL, 1)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.state", "offline")
	offline.Store(false)
	<-arrived
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	broken.Store(false)
	close(release)
	waitDream(t, events, "dream.card", "failed")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitDream(t, events, "dream.state", "quota_reached")
	cards := dreamCards(t, f)
	if len(cards) != 1 || cards[0].Format != "single" || len(cards[0].Jobs) != 1 {
		t.Fatalf("retry did not replace the failed set: %+v", cards)
	}
	id := cards[0].ID
	m := cards[0].Jobs[0].Media[0].ID
	apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, id), fmt.Sprintf(`{"action":"rate","ratings":{"%d":-0.5}}`, m), nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", "/api/admin/work", `{"videoSeconds":8}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":0,"videoLimit":null}`, nil, 200).Body.Close()
	apitest.Until(t, events, func(e apitest.Event) bool {
		return e.Kind == "dream.card" && strings.Contains(string(e.Data), `"status":"ready"`)
	})
	cards = dreamCards(t, f)
	if len(cards) != 1 || cards[0].Kind != "video" || len(cards[0].Jobs) != 1 || len(cards[0].Jobs[0].Media) != 1 {
		t.Fatalf("video did not use its separate allowance: %+v", cards)
	}
	if got := seconds.Load(); got != "8" {
		t.Fatalf("Dream did not ask for Settings › Models' video length: %v", got)
	}
}

// A card shows once its image is done, though the text model is still writing Dream's next idea.
func TestDreamShowsAFinishedCardWhileItWritesTheNext(t *testing.T) {
	t.Parallel()
	var db atomic.Pointer[store.Store]
	var once sync.Once
	writing, release, gaveUp := make(chan struct{}), make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /admin/fleet":
			dreamFleet(w)
		case "GET /v1/models":
			dreamModels(w)
		case "POST /v1/images/generations":
			<-writing
			dreamImage(w)
		case "POST /v1/chat/completions":
			body, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(body))
			var ahead bool
			if err := db.Load().Read(r.Context(), func(tx *sql.Tx) error {
				return tx.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM dream_cards WHERE status='generating')").Scan(&ahead)
			}); err != nil {
				t.Error(err)
			}
			if ahead && dreamWrites(body) {
				once.Do(func() {
					close(writing)
					select {
					case <-release:
					case <-r.Context().Done():
						close(gaveUp)
					}
				})
			}
			dreamWriter(w, r)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	defer close(release)
	f := dreamFixture(t, upstream.URL, 3)
	db.Store(f.DB)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	// Dream gives up on a writer that stays silent, which ends its step.
	select {
	case <-gaveUp:
		t.Fatal("the finished card was ready only once Dream had given up on its writer")
	default:
	}
	if cards := dreamCards(t, f); len(cards) != 1 || len(cards[0].Jobs) != 1 || len(cards[0].Jobs[0].Media) != 1 || len(unfinishedCards(t, f)) != 0 {
		t.Fatalf("the finished card should be ready with its image while the writer is held: %+v", cards)
	}
}

func TestDreamPauseCancelsWaitingJobsAndResumeRunsTheirCards(t *testing.T) {
	t.Parallel()
	var generations atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /admin/fleet":
			dreamFleet(w)
		case "GET /v1/models":
			dreamModels(w)
		case "POST /v1/images/generations":
			generations.Add(1)
			dreamImage(w)
		case "POST /v1/chat/completions":
			dreamWriter(w, r)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := dreamFixture(t, upstream.URL, 1)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	// The account's paused queue keeps Dream's job waiting, unsent.
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "generating")
	apitest.Request(t, f, "POST", dreamAPI+"/pause", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "pending")
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	if cards := unfinishedCards(t, f); len(cards) != 1 || cards[0].Status != "pending" || generations.Load() != 0 {
		t.Fatalf("pause should cancel the waiting job and keep its card: %d generations, %+v", generations.Load(), cards)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	if cards := dreamCards(t, f); len(cards) != 1 || len(cards[0].Jobs) != 1 || generations.Load() != 1 {
		t.Fatalf("resume should run the kept card once: %d generations, %+v", generations.Load(), cards)
	}
}

func TestDreamRunsATemporarilyFailedMemberOnceMore(t *testing.T) {
	t.Parallel()
	var generations atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /admin/fleet":
			dreamFleet(w)
		case "GET /v1/models":
			dreamModels(w)
		case "POST /v1/images/generations":
			if generations.Add(1) == 1 {
				http.Error(w, "worker lost", 500)
				return
			}
			dreamImage(w)
		case "POST /v1/chat/completions":
			dreamWriter(w, r)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := dreamFixture(t, upstream.URL, 1)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	waitDream(t, events, "dream.state", "quota_reached")
	cards := dreamCards(t, f)
	if len(cards) != 1 || cards[0].Status != "ready" || len(cards[0].Jobs) != 1 || len(cards[0].Jobs[0].Media) != 1 || generations.Load() != 2 {
		t.Fatalf("the failed member should run once more in its card: %d generations, %+v", generations.Load(), cards)
	}
}

// A member whose model couldn't load runs once more on the closest working model Dream may use.
func TestDreamRunsAMemberWhoseModelCouldNotLoadOnAnotherModel(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var models []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			dreamModels(w)
		case "GET /admin/fleet":
			dreamFleet(w)
		case "POST /v1/images/generations":
			var sent struct{ Model string }
			_ = json.NewDecoder(r.Body).Decode(&sent)
			mu.Lock()
			models = append(models, sent.Model)
			first := len(models) == 1
			mu.Unlock()
			if first {
				http.Error(w, `{"error":{"message":"model could not be loaded","code":"weights_unavailable"}}`, http.StatusInternalServerError)
				return
			}
			dreamImage(w)
		case "POST /v1/chat/completions":
			dreamWriter(w, r)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := dreamFixture(t, upstream.URL, 1)
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	mu.Lock()
	defer mu.Unlock()
	if len(models) != 2 || models[0] == models[1] {
		t.Fatalf("ran on %v, want the second run on another model", models)
	}
}

// A member that keeps failing runs twice on its model, then once on another, and no more.
func TestDreamMovesAMemberThatFailsTwiceToAnotherModel(t *testing.T) {
	t.Parallel()
	for _, end := range []string{"ready", "failed"} {
		t.Run(end, func(t *testing.T) {
			t.Parallel()
			var mu sync.Mutex
			var first string
			var models []string
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.Path {
				case "GET /v1/models":
					dreamModels(w)
				case "GET /admin/fleet":
					dreamFleet(w)
				case "POST /v1/images/generations":
					var sent struct{ Model, Prompt string }
					_ = json.NewDecoder(r.Body).Decode(&sent)
					mu.Lock()
					first = cmp.Or(first, sent.Prompt)
					if sent.Prompt == first {
						models = append(models, sent.Model)
					}
					fails := end == "failed" || len(models) < 3
					mu.Unlock()
					if fails {
						http.Error(w, "worker lost", 500)
						return
					}
					dreamImage(w)
				case "POST /v1/chat/completions":
					dreamWriter(w, r)
				case "POST /v1/embeddings":
					dreamEmbeddings(w, r)
				default:
					http.NotFound(w, r)
				}
			}))
			defer upstream.Close()
			f := dreamFixture(t, upstream.URL, 1)
			apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
			apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0}`, nil, 200).Body.Close()
			events := apitest.Stream(t, f, "")
			apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
			// Another card, written ahead, may end before the one followed here.
			for ran := 0; ran < 3; {
				waitDream(t, events, "dream.card", end)
				mu.Lock()
				ran = len(models)
				mu.Unlock()
			}
			mu.Lock()
			defer mu.Unlock()
			if len(models) != 3 || models[0] != models[1] || models[1] == models[2] {
				t.Fatalf("ran on %v, want twice on one model then once on another", models)
			}
		})
	}
}

// clipUpstream is a Radiance whose clips run 12 seconds, telling started of each and whether it opens on a picture.
func clipUpstream(started func(pictured bool)) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /admin/fleet":
			dreamFleet(w)
		case "GET /v1/models":
			dreamModels(w)
		case "POST /v1/videos":
			body, _ := io.ReadAll(r.Body)
			started(strings.Contains(string(body), "input_reference"))
			io.WriteString(w, `{"id":"fixture-video-job","status":"queued"}`)
		case "GET /v1/videos/fixture-video-job":
			io.WriteString(w, `{"id":"fixture-video-job","status":"completed","seconds":"12","size":"16x16"}`)
		case "GET /v1/videos/fixture-video-job/content":
			io.WriteString(w, "fixture clip")
		case "POST /v1/chat/completions":
			dreamWriter(w, r)
		case "POST /v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
}

func TestDreamContinuesKeptClipsToTargetLength(t *testing.T) {
	t.Parallel()
	var starts []bool
	var mu sync.Mutex
	upstream := clipUpstream(func(pictured bool) {
		mu.Lock()
		defer mu.Unlock()
		starts = append(starts, pictured)
	})
	defer upstream.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-videos": 5}},
		"taste": {Enabled: true},
	}), "fixture-video")
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"targetLength":25}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0,"targetLength":20,"pauseAfterUnseenImages":1,"pauseAfterUnseenVideos":1}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	ready := func() dreamCard {
		t.Helper()
		apitest.Until(t, events, func(e apitest.Event) bool {
			return e.Kind == "dream.card" && strings.Contains(string(e.Data), `"status":"ready"`)
		})
		cards := dreamCards(t, f)
		if len(cards) != 1 || len(cards[0].Jobs) != 1 {
			t.Fatalf("expected one ready clip: %+v", cards)
		}
		apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, cards[0].ID), `{"action":"keep"}`, nil, 204).Body.Close()
		return cards[0]
	}
	ready()
	if continued := ready(); !strings.HasPrefix(continued.Reason, "Continuing a clip you kept") {
		t.Fatalf("a kept 12 s clip below a 20 s target should be continued: %+v", continued)
	}
	if next := ready(); strings.HasPrefix(next.Reason, "Continuing") {
		t.Fatalf("a 24 s chain should not be continued past a 20 s target: %+v", next)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(starts) != 3 || starts[0] || !starts[1] || starts[2] {
		t.Fatalf("only the continuation should start from the kept clip's last frame: %v", starts)
	}
}

// With images on but nothing to make of them, Dream continues the clip it can.
func TestDreamMakesTheOtherKindWhereOneHasNothing(t *testing.T) {
	t.Parallel()
	upstream := clipUpstream(func(bool) {})
	defer upstream.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 50, "daily-limit-videos": 5}},
		"taste": {Enabled: true},
	}), "fixture-image-a", "fixture-video")
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":0,"videoLimit":null}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":100,"mixComparisons":0,"mixExisting":0,"pauseAfterUnseenVideos":1}`, nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	clip := dreamCards(t, f)[0]
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":null}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixExisting":100,"targetLength":20}`, nil, 200).Body.Close()
	waitState(t, f, "waiting", "Waiting on 1 Video to Judge")
	apitest.Request(t, f, "PUT", fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, clip.ID), `{"action":"keep"}`, nil, 204).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	if cards := dreamCards(t, f); len(cards) != 1 || !strings.HasPrefix(cards[0].Reason, "Continuing a clip you kept") {
		t.Fatalf("Dream should continue the kept clip: %+v", cards)
	}
}

// A card whose result was deleted since it was drawn still takes its verdict on what remains, even
// from a client that still shows the deleted take.
func TestDreamJudgesACardMissingADeletedResult(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1}},
		"taste": {Enabled: true},
	}), radiancefake.ImageModel)
	events := apitest.Stream(t, f, "")
	apitest.Exec(t, f, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at) VALUES (1,'pair',2,'image','ready','a lantern in fog','New idea',1)`)
	var media []int64
	for range 2 {
		apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"a lantern in fog"}}`, nil, 202).Body.Close()
		var made struct {
			ID      int64
			Results []struct{ ID int64 }
		}
		if json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &made) != nil || len(made.Results) != 1 {
			t.Fatal("the card's image was not made")
		}
		apitest.Exec(t, f, `INSERT INTO dream_jobs(card_id,job_id) VALUES (1,?)`, made.ID)
		media = append(media, made.Results[0].ID)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprintf("/api/media/%d", media[1]), "", nil, 204).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/cards/1/verdict", fmt.Sprintf(`{"action":"members","members":{"%d":"pass","%d":"pass"},"reason":"taste"}`, media[0], media[1]), nil, 204).Body.Close()
	var status, choices string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT status,(SELECT group_concat(media_id||'='||choice) FROM dream_members WHERE card_id=1) FROM dream_cards WHERE id=1`).Scan(&status, &choices)
	}); err != nil || status != "decided" || choices != fmt.Sprintf("%d=pass", media[0]) {
		t.Fatalf("card %q with choices %q: %v", status, choices, err)
	}
	// A second verdict on the decided card is a genuine conflict.
	apitest.Request(t, f, "PUT", dreamAPI+"/cards/1/verdict", `{"action":"dislike"}`, nil, 409).Body.Close()
}

// An administrator edits another account's Taste and Dream; the account starts with Dream paused.
func TestAdministratorSetsAccountTasteAndDream(t *testing.T) {
	t.Parallel()
	f := dreamFixture(t, "", 4)
	other, err := f.DB.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	base := fmt.Sprintf("/api/plugins/taste/accounts/%d/profile", other.ID)
	apitest.Request(t, f, "PATCH", base, `{"likes":{"text":"coastlines","refs":[]}}`, nil, 200).Body.Close()
	if got := apitest.ReadJSON[struct {
		Preferences struct{ Likes struct{ Text string } }
	}](t, apitest.Request(t, f, "GET", base, "", nil, 200)); got.Preferences.Likes.Text != "coastlines" {
		t.Fatalf("taste: %+v", got)
	}
	dream := fmt.Sprintf("/api/plugins/dream/accounts/%d/", other.ID)
	if got := apitest.ReadJSON[struct{ Paused bool }](t, apitest.Request(t, f, "GET", dream+"state", "", nil, 200)); !got.Paused {
		t.Fatal("a new account's Dream is not paused")
	}
	apitest.Request(t, f, "POST", dream+"resume", "", nil, 200).Body.Close()
	if got := apitest.ReadJSON[struct{ Paused bool }](t, apitest.Request(t, f, "GET", dream+"state", "", nil, 200)); got.Paused {
		t.Fatal("Dream did not resume")
	}
}

// Once Grok's week is used past Stops Cloud At, Dream makes its cards on local models and says so.
func TestDreamRunsLocallyWhileGrokCreditsAreHeld(t *testing.T) {
	t.Parallel()
	cliproxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v8/management/credentials":
			io.WriteString(w, `{"files":[{"provider":"xai","auth_index":"a"}]}`)
		case "/v8/management/requests/api-call":
			io.WriteString(w, `{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":92,\"currentPeriod\":{\"end\":\"2999-01-01T00:00:00Z\"}}}"}`)
		default:
			http.Error(w, "Grok should not run while held", http.StatusInternalServerError)
		}
	}))
	defer cliproxy.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": cliproxy.URL, "api-key-env": "STUDIO_TEST_CLOUD",
			"grok-usage": map[string]any{"url": cliproxy.URL, "management-key-env": "STUDIO_TEST_CLIPROXY_MANAGEMENT"}}},
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1}},
		"taste": {Enabled: true},
	}), radiancefake.ImageModel, "grok-imagine-image")
	credits := apitest.ReadJSON[struct {
		Providers []struct {
			Label    string
			Used     float64
			ResetsAt string
		}
		Held bool
	}](t, apitest.Request(t, f, "GET", "/api/plugins/cloud/text-credits", "", nil, 200))
	if len(credits.Providers) != 1 || credits.Providers[0].Label != "Grok" || credits.Providers[0].Used != 92 || !credits.Held {
		t.Fatalf("Cloud Credits should list Grok's weekly usage and the hold: %+v", credits)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	waitDream(t, events, "dream.card", "ready")
	cards := dreamCards(t, f)
	if len(cards) != 1 || len(cards[0].Jobs) != 1 || cards[0].Jobs[0].Model != radiancefake.ImageModel || len(cards[0].Jobs[0].Media) != 1 {
		t.Fatalf("held cloud work did not run locally: %+v", cards)
	}
	state := apitest.ReadJSON[struct {
		Cloud *struct {
			Today    int
			Held     bool
			ResetsAt string
		}
	}](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
	if state.Cloud == nil || !state.Cloud.Held || state.Cloud.Today != 0 || state.Cloud.ResetsAt == "" {
		t.Fatalf("Dream's status should say it is running locally until the quota resets: %+v", state.Cloud)
	}
}
