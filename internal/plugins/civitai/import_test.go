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
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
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
"meta":{"meta":{"prompt":"a heron in ink wash","negativePrompt":"blurry"}}}]}`)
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
	s := &service{Services: plugin.Services{Store: db, Media: files, Context: context.Background()}, client: client,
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
	var params map[string]string
	_ = json.Unmarshal(saved.Params, &params)
	if saved.Prompt != "a heron in ink wash" || params["negative_prompt"] != "blurry" || saved.Origin != "civitai" ||
		saved.OriginDetail != "painter" || params["source"] != "https://civitai.com/images/5" {
		t.Fatalf("imported %+v with %v", saved, params)
	}
}
