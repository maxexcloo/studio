package httpapi_test

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/recentprompts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestImportURL(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	f.Files.Public = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		body := io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))
		return &http.Response{StatusCode: 200, ContentLength: -1, Header: http.Header{}, Body: body, Request: r}, nil
	})}
	res, err := f.Client.Post(f.URL+"/api/media/import/url", "application/json", strings.NewReader(`{"url":"https://media.example/gum.png"}`))
	if err != nil {
		t.Fatal(err)
	}
	item := apitest.ReadJSON[items.Media](t, res)
	if res.StatusCode != 201 || item.Origin != "import" || item.OriginRef != "https://media.example/gum.png" || item.OriginDetail != "media.example" || item.Kind != "image" || item.Title != "gum.png" {
		t.Fatalf("import returned %d: %+v", res.StatusCode, item)
	}
	raw, _ := base64.StdEncoding.DecodeString(apitest.PNG)
	item = apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", item.ID), "", nil, 200))
	if item.FileName != "gum.png" || item.FileSize != int64(len(raw)) {
		t.Fatalf("file not described: %q, %d bytes", item.FileName, item.FileSize)
	}
}

// A seventeenth file refuses the whole upload before any of the first sixteen is stored.
func TestUploadRejectsMoreThanSixteenFiles(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for i := range 17 {
		part, err := form.CreateFormFile("files", fmt.Sprint(i, ".png"))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG))); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.URL+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.Client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 413 {
		t.Fatalf("17 files returned %d", res.StatusCode)
	}
	if stored := apitest.IDs(t, f, "/api/media?origin=upload"); len(stored) != 0 {
		t.Fatalf("a refused upload stored %d files", len(stored))
	}
}

// An upload may take longer to arrive than the server's usual read deadline.
func TestUploadOutlastsTheReadDeadline(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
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
	server := httptest.NewUnstartedServer(httpapi.API{Auth: accounts, DB: db, Events: hub, Media: files, PublicURL: "http://localhost"}.Handler())
	server.Config.ReadTimeout = 200 * time.Millisecond
	server.Start()
	t.Cleanup(server.Close)
	reader, writer := io.Pipe()
	form := multipart.NewWriter(writer)
	go func() {
		part, err := form.CreateFormFile("files", "slow.png")
		if err == nil {
			time.Sleep(500 * time.Millisecond)
			_, err = io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))
		}
		writer.CloseWithError(errors.Join(err, form.Close()))
	}()
	req, err := http.NewRequest("POST", server.URL+"/api/media/import", reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 201 {
		t.Fatalf("a slow upload returned %d", res.StatusCode)
	}
}

func TestGalleryUploadReviewAndExport(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("files", "fixture.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG))); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.URL+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.Client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 201 {
		data, _ := io.ReadAll(res.Body)
		res.Body.Close()
		t.Fatalf("upload returned %d: %s", res.StatusCode, data)
	}
	uploaded := apitest.ReadJSON[[]struct {
		Media *items.Media
		Error string
	}](t, res)
	if len(uploaded) != 1 || uploaded[0].Media == nil {
		t.Fatalf("file was not imported: %+v", uploaded)
	}
	item := *uploaded[0].Media
	if item.Origin != "upload" || item.Kind != "image" || item.Title != "fixture.png" {
		t.Fatalf("unexpected import: %+v", item)
	}
	// Uploads narrows by origin, and its Origin filter counts only what it holds.
	if got := apitest.IDs(t, f, "/api/media?uploads=true&origin=upload"); len(got) != 1 || len(apitest.IDs(t, f, "/api/media?uploads=true&origin=share")) != 0 {
		t.Fatalf("Uploads should narrow by origin: %v", got)
	}
	facets := apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters?uploads=true&origin=share", "", nil, 200))
	if len(facets.Origins) != 1 || facets.Origins[0].Value != "upload" {
		t.Fatalf("Uploads' Origin filter should list the origins it holds, its own choice aside: %+v", facets.Origins)
	}
	itemPath := fmt.Sprint("/api/media/", item.ID)
	marked := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "PATCH", itemPath+"/marks",
		`{"viewed":true,"review":"reviewed"}`, nil, 200))
	if marked.ViewedAt == nil || marked.Review != "reviewed" {
		t.Fatalf("review marks not saved: %+v", marked)
	}
	c := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", "/api/gallery/collections",
		fmt.Sprintf(`{"name":"Fixture Collection","mediaIds":[%d]}`, item.ID), nil, 200))
	filter := "?origin=upload&review=reviewed&collection=" + c.ID + "&viewed=true"
	listed := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media"+filter, "", nil, 200))
	if len(listed.Items) != 1 || listed.Items[0].ID != item.ID {
		t.Fatalf("filter missed its item: %+v", listed)
	}
	days := apitest.ReadJSON[[]listing.GalleryPeriod](t, apitest.Request(t, f, "GET", "/api/gallery/timeline"+filter, "", nil, 200))
	if len(days) != 1 || days[0].Items != 1 {
		t.Fatalf("timeline ignored filters: %+v", days)
	}
	ref := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", "/api/reference-assets/from-gallery", fmt.Sprintf(`{"mediaId":%d}`, item.ID), nil, 201))
	if ref.ID != item.ID {
		t.Fatal("reference changed the media identity")
	}
	if saved := apitest.References(t, f); !slices.Equal(saved, []int64{item.ID}) {
		t.Fatalf("saved references are %v", saved)
	}
	res = apitest.Request(t, f, "GET", fmt.Sprintf("/api/gallery/export?ids=%d", item.ID), "", nil, 200)
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(z.File) != 2 || z.File[0].Name != "manifest.json" {
		t.Fatalf("unexpected archive: %+v %v", z, err)
	}
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	prompt := "Recreate the fixture"
	recreated, _ := recreate(t, f, jobrequest.Reuse{Model: "fixture-image", Prompt: &prompt}, item.ID)
	if len(recreated) != 1 || recreated[0].ID == 0 || recreated[0].Status != "queued" ||
		recreated[0].Prompt != "Recreate the fixture" || recreated[0].ParentID == nil || *recreated[0].ParentID != item.ID {
		t.Fatalf("recreation did not return the persisted job: %+v", recreated)
	}
	apitest.Request(t, f, "GET", fmt.Sprint("/api/jobs/", recreated[0].ID), "", nil, 200).Body.Close()
	deleted := apitest.ReadJSON[[]struct{ Error string }](t, apitest.Request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"ids":[%d],"action":"delete"}`, item.ID), nil, 200))
	if len(deleted) != 1 || deleted[0].Error != "" {
		t.Fatalf("bulk delete failed: %+v", deleted)
	}
	apitest.Request(t, f, "GET", itemPath, "", nil, 404).Body.Close()
}

func TestHeldJobsRetryAndPromptHistory(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	result := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"image","model":%q,"request":{"prompt":"fixture held"}}`, radiancefake.ImageModel), nil, 202))
	jobPath := fmt.Sprint("/api/jobs/", result.ID)
	moved := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "PATCH", "/api/queue/position", fmt.Sprintf(`{"ids":[%d],"position":0}`, result.ID), nil, 200))
	if len(moved) != 1 || moved[0].Status != "queued" || moved[0].Line != 1 {
		t.Fatalf("held job was started or not moved: %+v", moved)
	}
	cancelled := apitest.ReadJSON[[]jobs.Job](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/queue/groups/%d/cancel-waiting", result.GroupID), "", nil, 200))
	if len(cancelled) != 1 || cancelled[0].Status != "cancelled" || !cancelled[0].Retryable {
		t.Fatalf("waiting job not cancelled: %+v", cancelled)
	}
	retry := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", jobPath+"/retry", "", nil, 202))
	if retry.ID == result.ID || retry.Status != "queued" {
		t.Fatalf("retry did not create a held job: %+v", retry)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	done := apitest.EventOf(t, events, "job.done")
	if !strings.Contains(string(done.Data), fmt.Sprintf(`"id":%d`, retry.ID)) {
		t.Fatalf("wrong job completed: %s", done.Data)
	}
	// Recent Prompts is off by default, so jobs submitted before turning it on are not recorded.
	history := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 0 {
		t.Fatalf("prompt history recorded while off by default: %+v", history)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture held"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	apitest.EventOf(t, events, "prompt.changed")
	history = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 || history[0].Prompt != "fixture held" {
		t.Fatalf("wrong prompt history: %+v", history)
	}
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture recent"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	if changed := apitest.EventOf(t, events, "prompt.changed"); !strings.Contains(string(changed.Data), `"prompt":"fixture recent"`) {
		t.Fatalf("submitting a prompt did not update Recent: %s", changed.Data)
	}
	// The same prompt in another case counts as another use; the negative prompt keeps its own Recent.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"Fixture Recent ","negative":"blurry"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	apitest.EventOf(t, events, "prompt.changed")
	if recent := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?q=recent", "", nil, 200)); len(recent) != 1 || recent[0].Uses != 2 {
		t.Fatalf("a prompt differing only in case should count as one with two uses: %+v", recent)
	}
	negative := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?field=negative", "", nil, 200))
	if len(negative) != 1 || negative[0].Prompt != "blurry" {
		t.Fatalf("the negative prompt should have its own Recent: %+v", negative)
	}
	if liked := apitest.ReadJSON[recentprompts.PromptRecord](t, apitest.Request(t, f, "POST", "/api/prompts?field=negative", `{"prompt":"watermark"}`, nil, 200)); !liked.Pinned || liked.Uses != 0 {
		t.Fatalf("liking an unsent negative prompt should keep it liked: %+v", liked)
	}
	apitest.Request(t, f, "DELETE", "/api/prompts?field=negative", "", nil, 204).Body.Close()
	if negative = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?field=negative", "", nil, 200)); len(negative) != 1 || negative[0].Prompt != "watermark" {
		t.Fatalf("clearing the negative Recent should keep its likes alone: %+v", negative)
	}
	// Videos keep their own Recent: a prompt pinned there stays out of the images' and survives their Clear.
	apitest.Request(t, f, "POST", "/api/prompts?kind=video", `{"prompt":"fixture recent"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", "/api/prompts?kind=video", `{"prompt":"fixture clip"}`, nil, 200).Body.Close()
	if images := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?kind=image", "", nil, 200)); len(images) != 2 || images[0].Pinned || images[0].Uses != 2 {
		t.Fatalf("a video's pin reached the images' Recent: %+v", images)
	}
	apitest.Request(t, f, "GET", "/api/prompts?kind=upscale", "", nil, 400).Body.Close()
	apitest.Request(t, f, "PATCH", fmt.Sprint("/api/prompts/", history[0].ID), `{"pinned":true}`, nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/prompts", "", nil, 204).Body.Close()
	history = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 || !history[0].Pinned {
		t.Fatal("clearing recent prompts removed a pin")
	}
	if videos := apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts?kind=video", "", nil, 200)); len(videos) != 2 || videos[0].Kind != "video" {
		t.Fatalf("videos should keep their own Recent: %+v", videos)
	}
	for _, body := range []string{`{"appearance":{"theme":"dark"}}`, `{"appearance":{"background":"warm"}}`, `{"promptHistory":"off"}`, `{"tileCaptions":"on"}`} {
		apitest.Request(t, f, "PATCH", "/api/preferences", body, nil, 400).Body.Close()
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false,"tileCaptions":"always"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"tileCaptions":null}`, nil, 200).Body.Close()
	prefs := apitest.ReadJSON[settings.Preferences](t, apitest.Request(t, f, "GET", "/api/preferences", "", nil, 200))
	if prefs.PromptHistory == nil || *prefs.PromptHistory || prefs.TileCaptions == nil || *prefs.TileCaptions != settings.TileShowAlways {
		t.Fatalf("preferences did not merge: %+v", prefs)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"appearance":{"accent":"teal","density":"compact","preset":"darkroom"}}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"appearance":{"density":null,"preset":"bloom"}}`, nil, 200).Body.Close()
	want := `"appearance":{"accent":"teal","density":"compact","preset":"bloom"}`
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "preferences.patched" && strings.Contains(string(ev.Data), want)
	})
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"private prompt"}}`, radiancefake.ImageModel), nil, 202).Body.Close()
	history = apitest.ReadJSON[[]recentprompts.PromptRecord](t, apitest.Request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 {
		t.Fatalf("disabled prompt history recorded a prompt: %+v", history)
	}
	sessions := apitest.ReadJSON[[]accounts.SessionDevice](t, apitest.Request(t, f, "GET", "/api/sessions", "", nil, 200))
	if len(sessions) != 1 || !sessions[0].Current || sessions[0].ID == "" {
		t.Fatalf("session inventory not usable: %+v", sessions)
	}
	me := apitest.ReadJSON[accounts.Account](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200))
	for _, hash := range []string{"other-phone", "other-laptop"} {
		if err := f.DB.Accounts.SaveSession(t.Context(), me.ID, hash, ""); err != nil {
			t.Fatal(err)
		}
	}
	if left := apitest.ReadJSON[[]accounts.SessionDevice](t, apitest.Request(t, f, "DELETE", "/api/sessions", "", nil, 200)); len(left) != 1 || left[0].ID != sessions[0].ID {
		t.Fatalf("Sign Out Others left %+v", left)
	}
	apitest.Request(t, f, "DELETE", "/api/sessions/"+sessions[0].ID, "", nil, 204).Body.Close()
	res := apitest.Request(t, f, "GET", "/api/sessions", "", nil, 200)
	var next []accounts.SessionDevice
	err := json.NewDecoder(res.Body).Decode(&next)
	res.Body.Close()
	if err != nil || len(next) != 1 || next[0].ID == sessions[0].ID {
		t.Fatal("revoked session stayed active")
	}
}

func TestCollectionMembersChangeAtomically(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "Gum trees", Params: "{}"}, {Kind: "image", Prompt: "Harbour", Params: "{}"}, {Kind: "image", Prompt: "Foreign", Params: "{}"}})
	other, err := f.DB.Accounts.Account(t.Context(), "second-owner", "Second owner")
	if err != nil {
		t.Fatal(err)
	}
	apitest.Exec(t, f, "UPDATE media SET account_id = ? WHERE id = ?", other.ID, items[2])
	apitest.Exec(t, f, "INSERT INTO gallery_collections VALUES (?, 'theirs', 'Theirs')", other.ID)
	c := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", "/api/gallery/collections", `{"name":"Coast"}`, nil, 200))
	path := "/api/gallery/collections/" + c.ID + "/media"
	members := func() []int64 { return apitest.IDs(t, f, "/api/media?collection="+c.ID) }
	// Two adds in sequence each keep the other's member, and repeating one is harmless.
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 200).Body.Close()
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[1]), nil, 200).Body.Close()
	if got := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d,%d]}`, items[0], items[1]), nil, 200)); got.Count != 2 || got.Name != "Coast" {
		t.Fatalf("adds lost or duplicated members: %+v", got)
	}
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[2]), nil, 404).Body.Close()
	apitest.Request(t, f, "POST", "/api/gallery/collections/theirs/media", fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 404).Body.Close()
	if got := members(); len(got) != 2 {
		t.Fatalf("foreign media joined the collection: %v", got)
	}
	holding := func(ids ...int64) []string {
		query := url.Values{}
		for _, id := range ids {
			query.Add("id", strconv.FormatInt(id, 10))
		}
		return apitest.ReadJSON[[]string](t, apitest.Request(t, f, "GET", "/api/gallery/collections/holding?"+query.Encode(), "", nil, 200))
	}
	if both, all := holding(items[0], items[1]), holding(items[0], items[1], items[2]); !slices.Equal(both, []string{c.ID}) || len(all) != 0 {
		t.Fatalf("collections holding two of three = %v, all three = %v", both, all)
	}
	apitest.Request(t, f, "GET", "/api/gallery/collections/holding?id=x", "", nil, 400).Body.Close()
	if got := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "DELETE", path, fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 200)); got.Count != 1 {
		t.Fatalf("remove left the member: %+v", got)
	}
	if got := members(); !slices.Equal(got, items[1:2]) {
		t.Fatalf("remove touched other members: %v", got)
	}
	apitest.Request(t, f, "DELETE", "/api/gallery/collections/theirs/media", fmt.Sprintf(`{"ids":[%d]}`, items[2]), nil, 404).Body.Close()
}

// A collection counts, by kind, what its pages list: not what is disliked, archived or deleted.
func TestCollectionCountsWhatEachPageLists(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	item := func(kind string) apitest.FixtureItem {
		return apitest.FixtureItem{Kind: kind, Prompt: "Coast", Params: "{}"}
	}
	items := apitest.AddItems(t, f, []apitest.FixtureItem{item("image"), item("video"), item("video"), item("image"), item("image")})
	c := apitest.ReadJSON[listing.Collection](t, apitest.Request(t, f, "POST", "/api/gallery/collections",
		fmt.Sprintf(`{"name":"Coast","mediaIds":[%d,%d,%d,%d,%d]}`, items[0], items[1], items[2], items[3], items[4]), nil, 200))
	if c.Count != 5 || c.Kinds["image"] != 3 || c.Kinds["video"] != 2 {
		t.Fatalf("saved: %+v", c)
	}
	apitest.Exec(t, f, "UPDATE media SET verdict='hide' WHERE id=?", items[3])
	apitest.Exec(t, f, "UPDATE media SET review='archived' WHERE id=?", items[4])
	apitest.Request(t, f, "POST", "/api/gallery/collections", `{"name":"Empty"}`, nil, 200).Body.Close()
	listed := apitest.ReadJSON[[]listing.Collection](t, apitest.Request(t, f, "GET", "/api/gallery/collections", "", nil, 200))
	if len(listed) != 2 || listed[0].Count != 3 || listed[0].Kinds["image"] != 1 || listed[0].Kinds["video"] != 2 || listed[1].Count != 0 {
		t.Fatalf("listed: %+v", listed)
	}
	for kind, n := range listed[0].Kinds {
		if got := apitest.IDs(t, f, "/api/media?kind="+kind+"&collection="+c.ID); len(got) != n {
			t.Fatalf("%s counts %d but lists %v", kind, n, got)
		}
	}
}

// Files shared into the installed app open the composer with the first, or cue the gallery that the share failed.
func TestShareTargetOpensTheComposer(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	client := *f.Client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	share := func(name string, content io.Reader) string {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		part, err := form.CreateFormFile("files", name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.Copy(part, content); err != nil {
			t.Fatal(err)
		}
		if err = form.Close(); err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest("POST", f.URL+"/share", &body)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", form.FormDataContentType())
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusSeeOther {
			t.Fatalf("share of %s returned %d", name, res.StatusCode)
		}
		return res.Header.Get("Location")
	}
	shared := share("gum.png", base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))
	id, ok := strings.CutPrefix(shared, "/create?shared=")
	if !ok {
		t.Fatalf("share went to %q", shared)
	}
	if item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", "/api/media/"+id, "", nil, 200)); item.Origin != "share" {
		t.Fatalf("shared file not kept as a share: %+v", item)
	}
	if failed := share("notes.txt", strings.NewReader("not media")); !strings.HasPrefix(failed, "/create?shareFailed=") || failed == "/create?shareFailed=" {
		t.Fatalf("failed share went to %q", failed)
	}
}

// silence is a tenth of a second of 8 kHz mono silence, as a WAV file.
func silence() []byte {
	samples := make([]byte, 1600)
	wav := append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(36+len(samples)))...)
	wav = append(wav, "WAVEfmt "...)
	wav = binary.LittleEndian.AppendUint32(wav, 16)
	wav = binary.LittleEndian.AppendUint16(wav, 1)
	wav = binary.LittleEndian.AppendUint16(wav, 1)
	wav = binary.LittleEndian.AppendUint32(wav, 8000)
	wav = binary.LittleEndian.AppendUint32(wav, 16000)
	wav = binary.LittleEndian.AppendUint16(wav, 2)
	wav = binary.LittleEndian.AppendUint16(wav, 16)
	wav = append(append(wav, "data"...), binary.LittleEndian.AppendUint32(nil, uint32(len(samples)))...)
	wav = append(wav, samples...)
	return wav
}

// A reference upload answers for each file, so one refused file doesn't hide the others; only
// pictures join the saved references.
func TestReferenceUploadAnswersPerFile(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	picture, err := base64.StdEncoding.DecodeString(apitest.PNG)
	if err != nil {
		t.Fatal(err)
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for _, file := range []struct {
		name string
		data []byte
	}{{"dot.png", picture}, {"notes.txt", []byte("not media")}, {"hum.wav", silence()}} {
		part, err := form.CreateFormFile("file", file.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = part.Write(file.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.URL+"/api/reference-assets/upload", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.Client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 201 {
		t.Fatalf("a partly refused upload returned %d", res.StatusCode)
	}
	uploaded := apitest.ReadJSON[[]struct {
		Name  string
		Media *items.Media
		Error string
	}](t, res)
	if len(uploaded) != 3 || uploaded[0].Media == nil || uploaded[1].Media != nil || uploaded[2].Media == nil {
		t.Fatalf("upload answered %+v", uploaded)
	}
	if uploaded[1].Name != "notes.txt" || uploaded[1].Error != "Not an image, video or audio file" {
		t.Fatalf("the refused file answered %+v", uploaded[1])
	}
	if uploaded[2].Media.Kind != "audio" {
		t.Fatalf("the sound was kept as %q", uploaded[2].Media.Kind)
	}
	if saved := apitest.References(t, f); !slices.Equal(saved, []int64{uploaded[0].Media.ID}) {
		t.Fatalf("saved references are %v", saved)
	}
}

func TestUploadKeepsAudio(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	wav := silence()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("files", "fixture.wav")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write(wav); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.URL+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.Client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	uploaded := apitest.ReadJSON[[]struct {
		Media *items.Media
		Error string
	}](t, res)
	if len(uploaded) != 1 || uploaded[0].Media == nil || uploaded[0].Media.Kind != "audio" {
		t.Fatalf("audio was not imported as audio: %+v", uploaded)
	}
	items := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?kind=audio&origin=upload", "", nil, 200))
	if len(items.Items) != 1 || items.Items[0].ID != uploaded[0].Media.ID {
		t.Fatalf("kind=audio missed the upload: %+v", items)
	}
	counts := apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=audio", "", nil, 200))
	if counts.Uploads != 1 {
		t.Fatalf("Audio's page counts missed the upload: %+v", counts)
	}
}

func TestBulkMarkViewed(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	now := time.Now().UnixMilli()
	var oldID, midID, newID int64
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		for _, spec := range []struct {
			out *int64
			at  int64
		}{{&oldID, now - 3*86_400_000}, {&midID, now - 86_400_000}, {&newID, now}} {
			if err := tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,review,verdict)
				VALUES (1,'image','x.png',64,64,0,'image/png','p','m',?,'composer','pending','neutral') RETURNING id`, spec.at).Scan(spec.out); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	res := apitest.ReadJSON[[]struct {
		ID    int64
		Error string
	}](t, apitest.Request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"action":"viewed","query":"kind=image&review=pending&verdict=neutral&viewed=false&until=%d"}`, now-1000), nil, 200))
	if len(res) != 2 || res[0].Error != "" || res[1].Error != "" {
		t.Fatalf("bulk viewed failed: %+v", res)
	}
	oldItem := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", oldID), "", nil, 200))
	midItem := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", midID), "", nil, 200))
	newItem := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", newID), "", nil, 200))
	if oldItem.ViewedAt == nil || oldItem.Review != "reviewed" || midItem.ViewedAt == nil || midItem.Review != "reviewed" {
		t.Fatalf("older items were not marked viewed & reviewed: old=%+v mid=%+v", oldItem, midItem)
	}
	if newItem.ViewedAt != nil || newItem.Review != "pending" {
		t.Fatalf("newer item should remain unviewed & pending: %+v", newItem)
	}
	counts := apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	if counts.Review != 1 {
		t.Fatalf("expected 1 review item left, got %+v", counts)
	}
	empty := apitest.ReadJSON[[]struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"action":"viewed","query":"kind=image&review=pending&viewed=false&until=%d"}`, now-1000), nil, 200))
	if len(empty) != 0 {
		t.Fatalf("expected empty result when nothing older matches, got %+v", empty)
	}
	// Undo names the items in a query, whose length isn't limited as a list of IDs is.
	apitest.Request(t, f, "POST", "/api/media/bulk", fmt.Sprintf(`{"action":"unviewed","query":"id=%d&id=%d"}`, oldID, midID), nil, 200)
	oldItem = apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", oldID), "", nil, 200))
	if oldItem.ViewedAt != nil || oldItem.Review != "pending" {
		t.Fatalf("undone item should be unviewed & pending: %+v", oldItem)
	}
	counts = apitest.ReadJSON[listing.GalleryCounts](t, apitest.Request(t, f, "GET", "/api/gallery/counts?kind=image", "", nil, 200))
	if counts.Review != 3 {
		t.Fatalf("expected all 3 review items back, got %+v", counts)
	}
}
