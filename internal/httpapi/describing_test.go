package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

type described struct {
	apitest.Fixture
	service *gallery.Service
	hub     *events.Hub
	dir     string
}

// describedStudio starts a Studio that describes its gallery, once it has run any setup statements.
func describedStudio(t *testing.T, window radiance.Window, radianceHandler http.Handler, vision string, assistant *radiance.Assistant, setup ...string) described {
	t.Helper()
	upstream := httptest.NewServer(radianceHandler)
	t.Cleanup(upstream.Close)
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	dir := t.TempDir()
	db, err := apitest.OpenDB(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	accounts, err := auth.New(ctx, db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	client := radiance.New(upstream.URL, "fixture-key")
	jobs := queue.New(ctx, db, files, hub, provider.Radiance(db, files, client, 20*time.Millisecond))
	background := radiance.NewBackground(client.FleetLoad, window, 6000)
	if assistant == nil {
		assistant = &radiance.Assistant{}
	}
	service := gallery.New(db, files, client, background, hub, config.Models{Vision: vision, Embedding: radiancefake.EmbedModel}, apitest.SwitchesOn, assistant)
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: hub, Media: files, Gallery: service, Queue: jobs, Radiance: client, PublicURL: "http://localhost"}.Handler())
	t.Cleanup(func() { server.CloseClientConnections(); server.Close() })
	f := apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db, Files: files}
	apitest.Request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	for _, statement := range setup {
		apitest.Exec(t, f, statement)
	}
	done := make(chan struct{})
	go func() { service.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done; jobs.Wait() })
	return described{f, service, hub, dir}
}

func TestGalleryDescribesInBackgroundAndFindsSimilar(t *testing.T) {
	t.Parallel()
	// Vectors run beside the job, so they wait until each item has its look below.
	looked, fake := make(chan struct{}), radiancefake.New()
	// The last caption is held until its count is read, as the pass may still be working.
	var holding atomic.Bool
	held := make(chan struct{})
	d := describedStudio(t, radiance.Window{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if holding.Load() {
			select {
			case <-held:
			case <-r.Context().Done():
				return
			}
		}
		if r.URL.Path == "/v1/embeddings" {
			select {
			case <-looked:
			case <-r.Context().Done():
				return
			}
		}
		fake.ServeHTTP(w, r)
	}), radiancefake.ChatModel, nil,
		// Work waits while a job runs, then starts when it ends.
		"INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'image','fixture','{}','running',0,0)")
	f := d.Fixture
	events := apitest.Stream(t, f, "")
	now := time.Now().UnixMilli()
	shown := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "Gum trees", Params: "{}", Width: 64, Height: 64, Created: now},
		{Kind: "image", Prompt: "Gum trees again", Params: "{}", Width: 64, Height: 64, Created: now + 1},
		{Kind: "image", Prompt: "Red desert", Params: "{}", Width: 64, Height: 64, Created: now + 2},
		{Kind: "image", Prompt: "Unreadable", Params: "{}", Width: 64, Height: 64, Created: now + 3},
	})
	apitest.Request(t, f, "PATCH", fmt.Sprintf("/api/media/%d", shown[2]), `{"title":"Kept Title"}`, nil, 200).Body.Close()
	apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "media.updated" })
	for i, look := range []string{"alpha", "alpha", "beta", "reject"} {
		item, err := f.DB.Items.Media(t.Context(), 1, shown[i])
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(d.dir, "studio", item.Path+".webp"), []byte(look+" thumbnail"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	close(looked)
	items.MediaCreated.Publish(d.hub.Publish, 1, items.Media{})
	time.Sleep(100 * time.Millisecond)
	if status := apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "GET", "/api/admin/gallery/descriptions", "", nil, 200)); status.DescriptionStatus.Captions != 4 {
		t.Fatalf("worked beside a running job: %+v", status)
	}
	apitest.Exec(t, f, "UPDATE jobs SET status = 'done'")
	jobs.JobDone.Publish(d.hub.Publish, 1, jobs.Job{})
	for range shown[:3] {
		apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "media.updated" })
	}
	first, err := f.DB.Items.Media(t.Context(), 1, shown[0])
	kept, _ := f.DB.Items.Media(t.Context(), 1, shown[2])
	// The PATCHed title is a person's, which descriptions keep.
	if err != nil || first.Title != "Synthetic Landscape" || !slices.Equal(first.Tags, []string{"landscape", "synthetic", "bright foreground"}) || kept.Title != "Kept Title" {
		t.Fatalf("descriptions: %+v %+v", first, kept)
	}
	if found := apitest.IDs(t, f, "/api/media?tag=bright+foreground&q=synthetic"); len(found) != 3 {
		t.Fatalf("captions and tags are not searchable: %v", found)
	}
	var similar []int64
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		similar, _, _ = d.service.Similar(t.Context(), 1, shown[:1], "close")
		if len(similar) == 2 || time.Now().After(deadline) {
			break
		}
	}
	if len(similar) != 2 || similar[0] != shown[1] || similar[1] != shown[2] {
		t.Fatalf("similar ranking: %v", similar)
	}
	if listed := apitest.IDs(t, f, fmt.Sprintf("/api/media?similar=%d", shown[0])); !slices.Equal(listed, similar) {
		t.Fatalf("the gallery lists Similar in its order: %v, want %v", listed, similar)
	}
	// An item with no vector yet lists nothing and says it is waiting, where a ranked one does not.
	type waiting struct {
		Items   []items.Media `json:"items"`
		Pending bool          `json:"pending"`
	}
	if got := apitest.ReadJSON[waiting](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media?similar=%d", shown[3]), "", nil, 200)); !got.Pending || len(got.Items) != 0 {
		t.Fatalf("an item without a vector is not pending: %+v", got)
	}
	if got := apitest.ReadJSON[waiting](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media?similar=%d&strictness=loose", shown[0]), "", nil, 200)); got.Pending || len(got.Items) != 2 {
		t.Fatalf("a ranked item is pending: %+v", got)
	}

	// Administrators hear what the pass has left once it stops.
	apitest.Until(t, events, func(ev apitest.Event) bool {
		var status gallery.Status
		return ev.Kind == "descriptions.progress" && json.Unmarshal(ev.Data, &status) == nil &&
			status.DescriptionStatus.Captions == 1 && status.DescriptionStatus.Vectors == 1
	})
	// The unreadable image waits alone; the rest were read beside it.
	status := apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "GET", "/api/admin/gallery/descriptions", "", nil, 200))
	if !status.Captions || !status.Vectors || status.DescriptionStatus.Captions != 1 || status.DescriptionStatus.Vectors != 1 {
		t.Fatalf("description status: %+v", status)
	}
	// Catch Up retries what is left and answers with it.
	if left := apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "POST", "/api/admin/gallery/descriptions", "", nil, 200)); left.DescriptionStatus.Captions != 1 {
		t.Fatalf("catch up: %+v", left)
	}
	// A caption from older instructions is out of date and written again.
	holding.Store(true)
	apitest.Exec(t, f, "UPDATE media SET described = 'old' WHERE id = ?", shown[0])
	if left := apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "POST", "/api/admin/gallery/descriptions", "", nil, 200)); left.DescriptionStatus.Captions != 2 {
		t.Fatalf("out of date: %+v", left)
	}
	close(held)
	apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "media.updated" })
	if status := apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "GET", "/api/admin/gallery/descriptions", "", nil, 200)); status.DescriptionStatus.Captions != 1 {
		t.Fatalf("recaptioned: %+v", status)
	}
}

// Vectors are a pass of their own, so they go ahead while captions wait for the window.
func TestGalleryEmbedsWhileCaptionsWaitForTheWindow(t *testing.T) {
	t.Parallel()
	hour := time.Duration(time.Now().UTC().Hour()) * time.Hour
	d := describedStudio(t, radiance.Window{From: hour + 2*time.Hour, To: hour + 3*time.Hour, Location: time.UTC}, radiancefake.New(), radiancefake.ChatModel, nil)
	f := d.Fixture
	listed := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "Creek", Params: "{}", Width: 64, Height: 64, Created: 2000}})
	for _, id := range listed {
		item, err := f.DB.Items.Media(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(d.dir, "studio", item.Path+".webp"), []byte("alpha thumbnail"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	items.MediaCreated.Publish(d.hub.Publish, 1, items.Media{})
	var status gallery.Status
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if status = apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "GET", "/api/admin/gallery/descriptions", "", nil, 200)); status.DescriptionStatus.Vectors == 0 {
			break
		}
	}
	if status.DescriptionStatus.Vectors != 0 || status.DescriptionStatus.Captions != 2 {
		t.Fatalf("vectors waited for captions, or captions ran outside the window: %+v", status)
	}
}

// A finished job's results are outlined from their prompt at once with the chat model already
// open, never the parked vision model, which still describes them in its window.
func TestFinishedResultsAreOutlinedWithAResidentChatModel(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var asked []string
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && r.URL.Path == "/v1/models":
			recorded := httptest.NewRecorder()
			fake.ServeHTTP(recorded, r)
			var catalogue struct{ Data []json.RawMessage }
			if err := json.Unmarshal(recorded.Body.Bytes(), &catalogue); err != nil {
				t.Error(err)
			}
			catalogue.Data = append(catalogue.Data, json.RawMessage(`{"id":"fixture-large","state":"parked","capabilities":{"chat":true,"image":true}}`))
			json.NewEncoder(w).Encode(catalogue)
			return
		case r.URL.Path == "/v1/chat/completions":
			var body struct{ Model string }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			mu.Lock()
			asked = append(asked, body.Model)
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	})
	hour := time.Duration(time.Now().UTC().Hour()) * time.Hour
	d := describedStudio(t, radiance.Window{From: hour + 2*time.Hour, To: hour + 3*time.Hour, Location: time.UTC}, upstream, "fixture-large", nil)
	f := d.Fixture
	events := apitest.Stream(t, f, "")
	prompt := `fixture:reply {"title":"Green Vase Beside Open Book","caption":"A green vase beside an open book.","tags":["Vase","book"]}`
	body, _ := json.Marshal(map[string]any{"kind": "image", "model": radiancefake.ImageModel, "request": map[string]any{"prompt": prompt}})
	apitest.Request(t, f, "POST", "/api/jobs", string(body), nil, 202).Body.Close()
	var item items.Media
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "media.updated" && json.Unmarshal(ev.Data, &item) == nil && item.Caption != ""
	})
	mu.Lock()
	defer mu.Unlock()
	if item.Title != "Green Vase Beside Open Book" || item.Caption != "A green vase beside an open book." ||
		!slices.Equal(item.Tags, []string{"vase", "book"}) || !slices.Equal(asked, []string{radiancefake.ChatModel}) {
		t.Fatalf("outlined %+v with %v, want the resident chat model once", item, asked)
	}
	status := apitest.ReadJSON[gallery.Status](t, apitest.Request(t, f, "GET", "/api/admin/gallery/descriptions", "", nil, 200))
	if status.DescriptionStatus.Captions == 0 {
		t.Fatalf("the outline counted as the vision pass's caption: %+v", status)
	}
}

func TestDescriptionsAreOffWithoutAnEmbeddingModel(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	apitest.Request(t, f, "GET", "/api/admin/gallery/descriptions", "", nil, 409).Body.Close()
}

// A cloud assistant model outlines finished results, though a Radiance chat model is open and idle.
func TestFinishedResultsAreOutlinedWithACloudAssistantModel(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			t.Error("the outline asked Radiance, not the cloud assistant model")
		}
		fake.ServeHTTP(w, r)
	})
	var mu sync.Mutex
	var asked []string
	cloud := func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		asked = append(asked, model)
		return `{"title":"Green Vase Beside Open Book","caption":"A green vase beside an open book.","tags":["vase"]}`, nil
	}
	hour := time.Duration(time.Now().UTC().Hour()) * time.Hour
	d := describedStudio(t, radiance.Window{From: hour + 2*time.Hour, To: hour + 3*time.Hour, Location: time.UTC}, upstream, "vision-chat", &radiance.Assistant{Model: "cloud/fixture-text", CloudChat: cloud})
	events := apitest.Stream(t, d.Fixture, "")
	body, _ := json.Marshal(map[string]any{"kind": "image", "model": radiancefake.ImageModel, "request": map[string]any{"prompt": "a green vase"}})
	apitest.Request(t, d.Fixture, "POST", "/api/jobs", string(body), nil, 202).Body.Close()
	var item items.Media
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "media.updated" && json.Unmarshal(ev.Data, &item) == nil && item.Caption != ""
	})
	mu.Lock()
	defer mu.Unlock()
	if item.Title != "Green Vase Beside Open Book" || !slices.Equal(asked, []string{"cloud/fixture-text"}) {
		t.Fatalf("outlined %+v with %v, want the cloud model once", item, asked)
	}
}

// While the cloud assistant model is out, outlines wait for a resident Radiance chat model and
// never load the fallback one.
func TestOutlinesWaitForAResidentModelWhileTheCloudModelIsOut(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var clouds int
	var local []string
	decided := make(chan struct{})
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == "GET" && r.URL.Path == "/v1/models":
			state := "resident"
			select {
			case <-decided:
			default:
				state = "cold"
				if clouds > 0 {
					defer close(decided)
				}
			}
			recorded := httptest.NewRecorder()
			fake.ServeHTTP(recorded, r)
			fmt.Fprint(w, strings.Replace(recorded.Body.String(), `"`+radiancefake.ChatModel+`","object":"model","state":"resident"`,
				`"`+radiancefake.ChatModel+`","object":"model","state":"`+state+`"`, 1))
			return
		case r.URL.Path == "/v1/chat/completions":
			var body struct{ Model string }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &body)
			local = append(local, body.Model)
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	})
	cloud := func(context.Context, string, []radiance.ChatMessage) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		clouds++
		return "", &remote.Error{Status: 429}
	}
	hour := time.Duration(time.Now().UTC().Hour()) * time.Hour
	d := describedStudio(t, radiance.Window{From: hour + 2*time.Hour, To: hour + 3*time.Hour, Location: time.UTC}, upstream, "vision-chat",
		&radiance.Assistant{Model: "cloud/fixture-text", Away: "fixture-large", CloudChat: cloud})
	events := apitest.Stream(t, d.Fixture, "")
	submit := func(prompt string) {
		body, _ := json.Marshal(map[string]any{"kind": "image", "model": radiancefake.ImageModel, "request": map[string]any{"prompt": prompt}})
		apitest.Request(t, d.Fixture, "POST", "/api/jobs", string(body), nil, 202).Body.Close()
	}
	submit("a green vase")
	<-decided
	submit(`fixture:reply {"title":"Open Book","caption":"An open book.","tags":["book"]}`)
	var item items.Media
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "media.updated" && json.Unmarshal(ev.Data, &item) == nil && item.Caption != ""
	})
	page := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, d.Fixture, "GET", "/api/media", "", nil, 200))
	mu.Lock()
	defer mu.Unlock()
	if item.Title != "Open Book" || len(page.Items) != 2 || page.Items[1].Caption != "" || clouds != 1 || !slices.Equal(local, []string{radiancefake.ChatModel}) {
		t.Fatalf("outlined %q, listed %d items, after asking the cloud model %d times and Radiance %v", item.Title, len(page.Items), clouds, local)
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
