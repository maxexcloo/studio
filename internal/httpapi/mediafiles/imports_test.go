package mediafiles_test

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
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
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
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
