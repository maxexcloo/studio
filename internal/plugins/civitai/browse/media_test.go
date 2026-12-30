package browse

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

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
	from := site.New(plugin.Services{}, client, "")
	from.Download = &http.Client{Transport: civitaitest.Pictures{PNG: png.Bytes()}}
	s := New(plugin.Services{}, from)
	read := func(id string) madewith.Generation {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/media/"+id+"/metadata", nil)
		r.SetPathValue("id", id)
		s.MetadataRoute(w, r, accounts.Account{Access: accounts.Access{Features: map[string]bool{}}})
		var answer struct{ Metadata madewith.Generation }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
			t.Fatalf("metadata %s answered %d: %s", id, w.Code, w.Body)
		}
		return answer.Metadata
	}
	if file := read("5"); file.Tool != "Automatic1111" || file.Prompt != "a lantern" || file.Model != "sdxl" ||
		len(file.Resources) != 1 || file.Resources[0].Name != "sdxl" {
		t.Fatalf("file metadata = %+v", file)
	}
	from.Download = &http.Client{Transport: civitaitest.Pictures{PNG: []byte("\xff\xd8\xff jpeg")}}
	if listed := read("6"); listed.Tool != "ComfyUI" || listed.Prompt != "a moth" {
		t.Fatalf("listed metadata = %+v", listed)
	}
}
