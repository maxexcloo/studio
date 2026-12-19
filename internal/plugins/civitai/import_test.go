package civitai

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

type pictures struct{ png []byte }

func (p pictures) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(p.png)), Header: http.Header{}}, nil
}

func TestImportKeepsThePromptAndWhoPostedIt(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"items":[{"id":5,"url":"https://image.civitai.com/key/uuid/original=true/uuid.png","type":"image","nsfwLevel":1,"username":"painter",
"meta":{"meta":{"prompt":"a heron in ink wash","negativePrompt":"blurry","steps":"20","cfgScale":7,"seed":18446744073709551615,"Model":"inkwell"}}}]}`)
	}))
	defer upstream.Close()
	dir := t.TempDir()
	db, err := store.Open(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := media.New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	picture, err := os.ReadFile("../../radiancefake/testdata/image.png")
	if err != nil {
		t.Fatal(err)
	}
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Media: files, Context: context.Background(), client: client,
		cache: &answers{entries: map[string]answer{}}, download: &http.Client{Transport: pictures{picture}}}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "/media/5/import", nil)
	r.SetPathValue("id", "5")
	s.importMedia(w, r, account)
	if w.Code != 201 {
		t.Fatalf("import answered %d: %s", w.Code, w.Body)
	}
	var saved store.Media
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	var params struct {
		Source     string
		ModelName  string `json:"model_name"`
		Generation generation
	}
	_ = json.Unmarshal(saved.SourceMetadata, &params)
	if saved.Prompt != "a heron in ink wash" || saved.Settings.Negative != "blurry" || saved.Origin != "civitai" ||
		saved.OriginDetail != "painter" || params.Source != "https://civitai.com/images/5" ||
		params.ModelName != "inkwell" || params.Generation.Steps != "20" || params.Generation.Guidance != "7" ||
		saved.Settings.Seed == nil || *saved.Settings.Seed != 18446744073709551615 {
		t.Fatalf("imported %+v with %+v", saved, params)
	}
}

func TestMetadataReadsTheFileElseCivitaisListing(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("imageId") == "6" {
			io.WriteString(w, `{"items":[{"id":6,"url":"https://image.civitai.com/key/b/original=true/b.jpeg","type":"image","nsfwLevel":1,
"meta":{"meta":{"prompt":"a moth","comfy":"{}"}}}]}`)
			return
		}
		io.WriteString(w, `{"items":[{"id":5,"url":"https://image.civitai.com/key/a/original=true/a.png","type":"image","nsfwLevel":1}]}`)
	}))
	defer upstream.Close()
	var png bytes.Buffer
	png.WriteString("\x89PNG\r\n\x1a\n")
	text := "parameters\x00a lantern\nSteps: 9, Seed: 3, Model: sdxl"
	png.Write([]byte{0, 0, 0, byte(len(text))})
	png.WriteString("tEXt" + text + "\x00\x00\x00\x00")
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	s := &service{client: client, cache: &answers{entries: map[string]answer{}}, download: &http.Client{Transport: pictures{png.Bytes()}}}
	read := func(id string) map[string]string {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/media/"+id+"/metadata", nil)
		r.SetPathValue("id", id)
		s.metadata(w, r, store.Account{Access: store.Access{Features: map[string]bool{}}})
		var answer struct{ Metadata map[string]string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
			t.Fatalf("metadata %s answered %d: %s", id, w.Code, w.Body)
		}
		return answer.Metadata
	}
	if file := read("5"); file["tool"] != "Automatic1111" || file["prompt"] != "a lantern" || file["model"] != "sdxl" {
		t.Fatalf("file metadata = %v", file)
	}
	s.download = &http.Client{Transport: pictures{[]byte("\xff\xd8\xff jpeg")}}
	if listed := read("6"); listed["tool"] != "ComfyUI" || listed["prompt"] != "a moth" {
		t.Fatalf("listed metadata = %v", listed)
	}
}

func TestModelsByIDsAndOversizedChunkedImport(t *testing.T) {
	var seenQueries []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/models":
			seenQueries = append(seenQueries, r.URL.RawQuery)
			io.WriteString(w, `{"items":[{"id":10,"name":"Safe Model","type":"LORA","nsfw":false,"modelVersions":[{"id":100,"name":"v1"}]},{"id":20,"name":"Adult Model","type":"LORA","nsfw":true,"modelVersions":[{"id":200,"name":"v1"}]}]}`)
		case "/images":
			io.WriteString(w, `{"items":[{"id":9,"url":"https://image.civitai.com/key/uuid/original=true/uuid.png","type":"image","nsfwLevel":1,"username":"painter"}]}`)
		}
	}))
	defer upstream.Close()
	dir := t.TempDir()
	db, err := store.Open(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := library.Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	files, err := media.New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	account.Access.Features = map[string]bool{}
	picture, err := os.ReadFile("../../radiancefake/testdata/image.png")
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Media: files, Context: context.Background(), client: client,
		cache: &answers{entries: map[string]answer{}}, download: &http.Client{Transport: pictures{picture}}}

	// ids forwards to Civitai /models?ids=... and applies NSFW filtering + annotate().
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/models?ids=10,20&ids=10", nil)
	s.models(w, r, account)
	if w.Code != 200 {
		t.Fatalf("models by ids answered %d: %s", w.Code, w.Body)
	}
	if len(seenQueries) != 1 || !strings.HasPrefix(seenQueries[0], "ids=10,20&") {
		t.Fatalf("unexpected Civitai query: %v", seenQueries)
	}
	var listed struct{ Items []model }
	if err := json.Unmarshal(w.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Items) != 1 || listed.Items[0].ID != 10 || listed.Items[0].Source != "https://civitai.com/models/10" {
		t.Fatalf("expected only safe annotated model 10, got %+v", listed.Items)
	}
	// Saving one more asks Civitai for that one alone.
	s.models(httptest.NewRecorder(), httptest.NewRequest("GET", "/models?ids=10,20,30", nil), account)
	if len(seenQueries) != 2 || !strings.HasPrefix(seenQueries[1], "ids=30&") {
		t.Fatalf("models already read were asked for again: %v", seenQueries)
	}

	// Chunked (ContentLength = -1) import larger than maxImportBytes fails instead of truncating.
	prev := maxImportBytes
	maxImportBytes = int64(len(picture) - 1)
	t.Cleanup(func() { maxImportBytes = prev })
	s.download = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, ContentLength: -1, Body: io.NopCloser(bytes.NewReader(picture)), Header: http.Header{}}, nil
	})}
	w = httptest.NewRecorder()
	r = httptest.NewRequest("POST", "/media/9/import", nil)
	r.SetPathValue("id", "9")
	s.importMedia(w, r, account)
	if w.Code != 502 || !strings.Contains(w.Body.String(), "upload limit") {
		t.Fatalf("oversized chunked import should fail cleanly, got %d: %s", w.Code, w.Body)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
