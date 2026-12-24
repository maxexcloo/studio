package httpapi_test

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestImportURL(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	f.files.Public = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		body := io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(png)))
		return &http.Response{StatusCode: 200, ContentLength: -1, Header: http.Header{}, Body: body, Request: r}, nil
	})}
	res, err := f.client.Post(f.url+"/api/media/import/url", "application/json", strings.NewReader(`{"url":"https://media.example/gum.png"}`))
	if err != nil {
		t.Fatal(err)
	}
	item := readJSON[store.Media](t, res)
	if res.StatusCode != 201 || item.Origin != "import" || item.OriginRef != "https://media.example/gum.png" || item.OriginDetail != "media.example" || item.Kind != "image" || item.Title != "gum.png" {
		t.Fatalf("import returned %d: %+v", res.StatusCode, item)
	}
	raw, _ := base64.StdEncoding.DecodeString(png)
	item = readJSON[store.Media](t, request(t, f, "GET", fmt.Sprint("/api/media/", item.ID), "", nil, 200))
	if item.FileName != "gum.png" || item.FileSize != int64(len(raw)) {
		t.Fatalf("file not described: %q, %d bytes", item.FileName, item.FileSize)
	}
}

// A seventeenth file refuses the whole upload before any of the first sixteen is stored.
func TestUploadRejectsMoreThanSixteenFiles(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for i := range 17 {
		part, err := form.CreateFormFile("files", fmt.Sprint(i, ".png"))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(png))); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.url+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 413 {
		t.Fatalf("17 files returned %d", res.StatusCode)
	}
	if stored := ids(t, f, "/api/media?origin=upload"); len(stored) != 0 {
		t.Fatalf("a refused upload stored %d files", len(stored))
	}
}

// An upload may take longer to arrive than the server's usual read deadline.
func TestUploadOutlastsTheReadDeadline(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := openDB(ctx, filepath.Join(dir, "studio.db"))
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
			_, err = io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(png)))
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
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("files", "fixture.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(png))); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", f.url+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 201 {
		data, _ := io.ReadAll(res.Body)
		res.Body.Close()
		t.Fatalf("upload returned %d: %s", res.StatusCode, data)
	}
	uploaded := readJSON[[]struct {
		Media *store.Media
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
	if got := ids(t, f, "/api/media?uploads=true&origin=upload"); len(got) != 1 || len(ids(t, f, "/api/media?uploads=true&origin=share")) != 0 {
		t.Fatalf("Uploads should narrow by origin: %v", got)
	}
	facets := readJSON[store.GalleryFacets](t, request(t, f, "GET", "/api/gallery/filters?uploads=true&origin=share", "", nil, 200))
	if len(facets.Origins) != 1 || facets.Origins[0].Value != "upload" {
		t.Fatalf("Uploads' Origin filter should list the origins it holds, its own choice aside: %+v", facets.Origins)
	}
	itemPath := fmt.Sprint("/api/media/", item.ID)
	marked := readJSON[store.Media](t, request(t, f, "PATCH", itemPath+"/marks",
		`{"viewed":true,"review":"reviewed"}`, nil, 200))
	if marked.ViewedAt == nil || marked.Review != "reviewed" {
		t.Fatalf("review marks not saved: %+v", marked)
	}
	c := readJSON[store.Collection](t, request(t, f, "POST", "/api/gallery/collections",
		fmt.Sprintf(`{"name":"Fixture Collection","mediaIds":[%d]}`, item.ID), nil, 200))
	filter := "?origin=upload&review=reviewed&collection=" + c.ID + "&viewed=true"
	items := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media"+filter, "", nil, 200))
	if len(items.Items) != 1 || items.Items[0].ID != item.ID {
		t.Fatalf("filter missed its item: %+v", items)
	}
	days := readJSON[[]store.GalleryPeriod](t, request(t, f, "GET", "/api/gallery/timeline"+filter, "", nil, 200))
	if len(days) != 1 || days[0].Items != 1 {
		t.Fatalf("timeline ignored filters: %+v", days)
	}
	ref := readJSON[store.Media](t, request(t, f, "POST", "/api/reference-assets/from-gallery", fmt.Sprintf(`{"mediaId":%d}`, item.ID), nil, 201))
	if ref.ID != item.ID {
		t.Fatal("reference changed the media identity")
	}
	request(t, f, "GET", fmt.Sprintf("/api/reference-assets/%d/file", ref.ID), "", nil, 200).Body.Close()
	res = request(t, f, "GET", fmt.Sprintf("/api/gallery/export?ids=%d", item.ID), "", nil, 200)
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(z.File) != 2 || z.File[0].Name != "manifest.json" {
		t.Fatalf("unexpected archive: %+v %v", z, err)
	}
	request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	prompt := "Recreate the fixture"
	recreated, _ := recreate(t, f, queue.Reuse{Model: "fixture-image", Prompt: &prompt}, item.ID)
	if len(recreated) != 1 || recreated[0].ID == 0 || recreated[0].Status != "queued" ||
		recreated[0].Prompt != "Recreate the fixture" || recreated[0].ParentID == nil || *recreated[0].ParentID != item.ID {
		t.Fatalf("recreation did not return the persisted job: %+v", recreated)
	}
	request(t, f, "GET", fmt.Sprint("/api/jobs/", recreated[0].ID), "", nil, 200).Body.Close()
	deleted := readJSON[[]struct{ Error string }](t, request(t, f, "POST", "/api/media/bulk",
		fmt.Sprintf(`{"ids":[%d],"action":"delete"}`, item.ID), nil, 200))
	if len(deleted) != 1 || deleted[0].Error != "" {
		t.Fatalf("bulk delete failed: %+v", deleted)
	}
	request(t, f, "GET", itemPath, "", nil, 404).Body.Close()
}

func TestHeldJobsRetryAndPromptHistory(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	result := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"image","model":%q,"request":{"prompt":"fixture held"}}`, radiancefake.ImageModel), nil, 202))
	jobPath := fmt.Sprint("/api/jobs/", result.ID)
	moved := readJSON[[]store.Job](t, request(t, f, "PATCH", "/api/queue/position", fmt.Sprintf(`{"ids":[%d],"position":0}`, result.ID), nil, 200))
	if len(moved) != 1 || moved[0].Status != "queued" || moved[0].Line != 1 {
		t.Fatalf("held job was started or not moved: %+v", moved)
	}
	cancelled := readJSON[[]store.Job](t, request(t, f, "POST", fmt.Sprintf("/api/queue/groups/%d/cancel-waiting", result.GroupID), "", nil, 200))
	if len(cancelled) != 1 || cancelled[0].Status != "cancelled" || !cancelled[0].Retryable {
		t.Fatalf("waiting job not cancelled: %+v", cancelled)
	}
	retry := readJSON[store.Job](t, request(t, f, "POST", jobPath+"/retry", "", nil, 202))
	if retry.ID == result.ID || retry.Status != "queued" {
		t.Fatalf("retry did not create a held job: %+v", retry)
	}
	events := stream(t, f, "")
	request(t, f, "PUT", "/api/queue", `{"paused":false}`, nil, 200).Body.Close()
	done := eventOf(t, events, "job.done")
	if !strings.Contains(string(done.data), fmt.Sprintf(`"id":%d`, retry.ID)) {
		t.Fatalf("wrong job completed: %s", done.data)
	}
	history := readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 || history[0].Prompt != "fixture held" {
		t.Fatalf("wrong prompt history: %+v", history)
	}
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"fixture recent"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	if changed := eventOf(t, events, "prompt.changed"); !strings.Contains(string(changed.data), `"prompt":"fixture recent"`) {
		t.Fatalf("submitting a prompt did not update Recent: %s", changed.data)
	}
	// The same prompt in another case counts as another use; the negative prompt keeps its own Recent.
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"Fixture Recent ","negative":"blurry"}}`,
		radiancefake.ImageModel), nil, 202).Body.Close()
	eventOf(t, events, "prompt.changed")
	if recent := readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts?q=recent", "", nil, 200)); len(recent) != 1 || recent[0].Uses != 2 {
		t.Fatalf("a prompt differing only in case should count as one with two uses: %+v", recent)
	}
	negative := readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts?field=negative", "", nil, 200))
	if len(negative) != 1 || negative[0].Prompt != "blurry" {
		t.Fatalf("the negative prompt should have its own Recent: %+v", negative)
	}
	if liked := readJSON[store.PromptRecord](t, request(t, f, "POST", "/api/prompts?field=negative", `{"prompt":"watermark"}`, nil, 200)); !liked.Pinned || liked.Uses != 0 {
		t.Fatalf("liking an unsent negative prompt should keep it liked: %+v", liked)
	}
	request(t, f, "DELETE", "/api/prompts?field=negative", "", nil, 204).Body.Close()
	if negative = readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts?field=negative", "", nil, 200)); len(negative) != 1 || negative[0].Prompt != "watermark" {
		t.Fatalf("clearing the negative Recent should keep its likes alone: %+v", negative)
	}
	// Videos keep their own Recent: a prompt pinned there stays out of the images' and survives their Clear.
	request(t, f, "POST", "/api/prompts?kind=video", `{"prompt":"fixture recent"}`, nil, 200).Body.Close()
	request(t, f, "POST", "/api/prompts?kind=video", `{"prompt":"fixture clip"}`, nil, 200).Body.Close()
	if images := readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts?kind=image", "", nil, 200)); len(images) != 2 || images[0].Pinned || images[0].Uses != 2 {
		t.Fatalf("a video's pin reached the images' Recent: %+v", images)
	}
	request(t, f, "GET", "/api/prompts?kind=upscale", "", nil, 400).Body.Close()
	request(t, f, "PATCH", fmt.Sprint("/api/prompts/", history[0].ID), `{"pinned":true}`, nil, 200).Body.Close()
	request(t, f, "DELETE", "/api/prompts", "", nil, 204).Body.Close()
	history = readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 || !history[0].Pinned {
		t.Fatal("clearing recent prompts removed a pin")
	}
	if videos := readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts?kind=video", "", nil, 200)); len(videos) != 2 || videos[0].Kind != "video" {
		t.Fatalf("videos should keep their own Recent: %+v", videos)
	}
	for _, body := range []string{`{"appearance":{"theme":"dark"}}`, `{"appearance":{"background":"warm"}}`, `{"promptHistory":"off"}`, `{"tileCaptions":"on"}`} {
		request(t, f, "PATCH", "/api/preferences", body, nil, 400).Body.Close()
	}
	request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false,"tileCaptions":"always"}`, nil, 200).Body.Close()
	request(t, f, "PATCH", "/api/preferences", `{"tileCaptions":null}`, nil, 200).Body.Close()
	prefs := readJSON[store.Preferences](t, request(t, f, "GET", "/api/preferences", "", nil, 200))
	if prefs.PromptHistory == nil || *prefs.PromptHistory || prefs.TileCaptions == nil || *prefs.TileCaptions != store.TileShowAlways {
		t.Fatalf("preferences did not merge: %+v", prefs)
	}
	request(t, f, "PATCH", "/api/preferences", `{"appearance":{"accent":"teal","density":"compact","preset":"darkroom"}}`, nil, 200).Body.Close()
	request(t, f, "PATCH", "/api/preferences", `{"appearance":{"density":null,"preset":"bloom"}}`, nil, 200).Body.Close()
	want := `"appearance":{"accent":"teal","density":"compact","preset":"bloom"}`
	until(t, events, func(ev event) bool {
		return ev.kind == "preferences.changed" && strings.Contains(string(ev.data), want)
	})
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"private prompt"}}`, radiancefake.ImageModel), nil, 202).Body.Close()
	history = readJSON[[]store.PromptRecord](t, request(t, f, "GET", "/api/prompts", "", nil, 200))
	if len(history) != 1 {
		t.Fatalf("disabled prompt history recorded a prompt: %+v", history)
	}
	sessions := readJSON[[]store.SessionDevice](t, request(t, f, "GET", "/api/sessions", "", nil, 200))
	if len(sessions) != 1 || !sessions[0].Current || sessions[0].ID == "" {
		t.Fatalf("session inventory not usable: %+v", sessions)
	}
	me := readJSON[store.Account](t, request(t, f, "GET", "/api/me", "", nil, 200))
	for _, hash := range []string{"other-phone", "other-laptop"} {
		if err := f.db.SaveSession(t.Context(), me.ID, hash, ""); err != nil {
			t.Fatal(err)
		}
	}
	if left := readJSON[[]store.SessionDevice](t, request(t, f, "DELETE", "/api/sessions", "", nil, 200)); len(left) != 1 || left[0].ID != sessions[0].ID {
		t.Fatalf("Sign Out Others left %+v", left)
	}
	request(t, f, "DELETE", "/api/sessions/"+sessions[0].ID, "", nil, 204).Body.Close()
	res := request(t, f, "GET", "/api/sessions", "", nil, 200)
	var next []store.SessionDevice
	err := json.NewDecoder(res.Body).Decode(&next)
	res.Body.Close()
	if err != nil || len(next) != 1 || next[0].ID == sessions[0].ID {
		t.Fatal("revoked session stayed active")
	}
}

func TestCollectionMembersChangeAtomically(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "")
	items := addItems(t, f, []fixtureItem{{kind: "image", prompt: "Gum trees", params: "{}"}, {kind: "image", prompt: "Harbour", params: "{}"}, {kind: "image", prompt: "Foreign", params: "{}"}})
	other, err := f.db.Account(t.Context(), "second-owner", "Second owner")
	if err != nil {
		t.Fatal(err)
	}
	exec(t, f, "UPDATE media SET account_id = ? WHERE id = ?", other.ID, items[2])
	exec(t, f, "INSERT INTO gallery_collections VALUES (?, 'theirs', 'Theirs')", other.ID)
	c := readJSON[store.Collection](t, request(t, f, "POST", "/api/gallery/collections", `{"name":"Coast"}`, nil, 200))
	path := "/api/gallery/collections/" + c.ID + "/media"
	members := func() []int64 { return ids(t, f, "/api/media?collection="+c.ID) }
	// Two adds in sequence each keep the other's member, and repeating one is harmless.
	request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 200).Body.Close()
	request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[1]), nil, 200).Body.Close()
	if got := readJSON[store.Collection](t, request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d,%d]}`, items[0], items[1]), nil, 200)); got.Count != 2 || got.Name != "Coast" {
		t.Fatalf("adds lost or duplicated members: %+v", got)
	}
	request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d]}`, items[2]), nil, 404).Body.Close()
	request(t, f, "POST", "/api/gallery/collections/theirs/media", fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 404).Body.Close()
	if got := members(); len(got) != 2 {
		t.Fatalf("foreign media joined the collection: %v", got)
	}
	if got := readJSON[store.Collection](t, request(t, f, "DELETE", path, fmt.Sprintf(`{"ids":[%d]}`, items[0]), nil, 200)); got.Count != 1 {
		t.Fatalf("remove left the member: %+v", got)
	}
	if got := members(); !slices.Equal(got, items[1:2]) {
		t.Fatalf("remove touched other members: %v", got)
	}
	request(t, f, "DELETE", "/api/gallery/collections/theirs/media", fmt.Sprintf(`{"ids":[%d]}`, items[2]), nil, 404).Body.Close()
}

// Files shared into the installed app open the composer with the first, or cue the gallery that the share failed.
func TestShareTargetOpensTheComposer(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	client := *f.client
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
		req, err := http.NewRequest("POST", f.url+"/share", &body)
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
	shared := share("gum.png", base64.NewDecoder(base64.StdEncoding, strings.NewReader(png)))
	id, ok := strings.CutPrefix(shared, "/create?shared=")
	if !ok {
		t.Fatalf("share went to %q", shared)
	}
	if item := readJSON[store.Media](t, request(t, f, "GET", "/api/media/"+id, "", nil, 200)); item.Origin != "share" {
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
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	picture, err := base64.StdEncoding.DecodeString(png)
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
	req, err := http.NewRequest("POST", f.url+"/api/reference-assets/upload", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 201 {
		t.Fatalf("a partly refused upload returned %d", res.StatusCode)
	}
	uploaded := readJSON[[]struct {
		Name  string
		Media *store.Media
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
	saved := ids(t, f, "/api/reference-assets")
	if len(saved) != 1 || saved[0] != uploaded[0].Media.ID {
		t.Fatalf("saved references are %v", saved)
	}
}

func TestUploadKeepsAudio(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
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
	req, err := http.NewRequest("POST", f.url+"/api/media/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := f.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	uploaded := readJSON[[]struct {
		Media *store.Media
		Error string
	}](t, res)
	if len(uploaded) != 1 || uploaded[0].Media == nil || uploaded[0].Media.Kind != "audio" {
		t.Fatalf("audio was not imported as audio: %+v", uploaded)
	}
	items := readJSON[pages[store.Media]](t, request(t, f, "GET", "/api/media?kind=audio&origin=upload", "", nil, 200))
	if len(items.Items) != 1 || items.Items[0].ID != uploaded[0].Media.ID {
		t.Fatalf("kind=audio missed the upload: %+v", items)
	}
	counts := readJSON[store.GalleryCounts](t, request(t, f, "GET", "/api/gallery/counts?kind=audio", "", nil, 200))
	if counts.Uploads != 1 {
		t.Fatalf("Audio's page counts missed the upload: %+v", counts)
	}
}
