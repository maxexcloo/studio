package civitai

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

type pictures struct{ png []byte }

func (p pictures) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(p.png)), Header: http.Header{}}, nil
}

func TestImportKeepsThePromptAndWhoPostedIt(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"items":[{"id":5,"url":"https://image.civitai.com/key/uuid/original=true/uuid.png","type":"image","nsfwLevel":1,"username":"painter","postId":7,
"meta":{"meta":{"prompt":"a heron in ink wash","negativePrompt":"blurry","steps":"20","cfgScale":7,"seed":18446744073709551615,"Model":"inkwell"}}}]}`)
	}))
	defer upstream.Close()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, err := media.New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	migrations, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(t.Context(), "civitai", migrations); err != nil {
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
	s := &service{Store: db, Media: files, Context: context.Background(), Publish: events.New().Publish, Enabled: func(string) bool { return false }, client: client,
		cache: &answers{entries: map[string]answer{}}, download: &http.Client{Transport: pictures{picture}}}
	if _, err := s.changeBookmarks(t.Context(), account, bookmarkChange{Items: []bookmarkEdit{{Kind: "media", ID: 5}}}); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "/media/5/import", nil)
	r.SetPathValue("id", "5")
	plugin.HandleStatus(201, s.importMedia).Serve(w, r, account)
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
		saved.Settings.Seed == nil || *saved.Settings.Seed != 18446744073709551615 || saved.SetID == nil {
		t.Fatalf("imported %+v with %+v", saved, params)
	}
	if saved.Verdict != "star" {
		t.Fatalf("a liked image arrived %q", saved.Verdict)
	}
	// Several import as a tool asks, one already here as itself and one Civitai lacks saying so.
	answer, err := s.saveTool(t.Context(), account, json.RawMessage(`{"action":"import","ids":[5,6]}`))
	if err != nil {
		t.Fatal(err)
	}
	if all := answer.([]imported); len(all) != 2 || all[0] != (imported{ID: 5, MediaID: saved.ID}) || all[1] != (imported{ID: 6, Error: "Civitai media not found"}) {
		t.Fatalf("imported several = %+v", all)
	}
}

func TestMetadataReadsTheFileElseCivitaisListing(t *testing.T) {
	t.Parallel()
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
	read := func(id string) generation {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/media/"+id+"/metadata", nil)
		r.SetPathValue("id", id)
		s.metadataRoute(w, r, store.Account{Access: store.Access{Features: map[string]bool{}}})
		var answer struct{ Metadata generation }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
			t.Fatalf("metadata %s answered %d: %s", id, w.Code, w.Body)
		}
		return answer.Metadata
	}
	if file := read("5"); file.Tool != "Automatic1111" || file.Prompt != "a lantern" || file.Model != "sdxl" ||
		len(file.Resources) != 1 || file.Resources[0].Name != "sdxl" {
		t.Fatalf("file metadata = %+v", file)
	}
	s.download = &http.Client{Transport: pictures{[]byte("\xff\xd8\xff jpeg")}}
	if listed := read("6"); listed.Tool != "ComfyUI" || listed.Prompt != "a moth" {
		t.Fatalf("listed metadata = %+v", listed)
	}
}

func TestModelsByIDsAndOversizedChunkedImport(t *testing.T) {
	t.Parallel()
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
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	migrations, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(t.Context(), "civitai", migrations); err != nil {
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
	plugin.Handle(s.models).Serve(w, r, account)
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
	plugin.Handle(s.models).Serve(httptest.NewRecorder(), httptest.NewRequest("GET", "/models?ids=10,20,30", nil), account)
	if len(seenQueries) != 2 || !strings.HasPrefix(seenQueries[1], "ids=30&") {
		t.Fatalf("models already read were asked for again: %v", seenQueries)
	}

}
