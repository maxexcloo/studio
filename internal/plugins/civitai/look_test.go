package civitai

import (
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

func TestCivitaiLookByIDsModelAndVersion(t *testing.T) {
	t.Parallel()
	picture, err := os.ReadFile("../../radiancefake/testdata/image.png")
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch r.URL.Path {
		case "/images":
			switch {
			case q.Get("ids") != "":
				io.WriteString(w, `{"items":[
					{"id":10,"url":"https://image.civitai.com/key/a/original=true/10.png","type":"image","nsfwLevel":1,"username":"painter","baseModel":"SDXL 1.0",
						"meta":{"meta":{"prompt":"a coastal lighthouse in mist","Model":"HorizonXL","civitaiResources":[{"type":"lora","modelVersionId":501,"weight":0.7}]}}},
					{"id":11,"url":"https://image.civitai.com/key/b/original=true/11.png","type":"image","nsfwLevel":8,"username":"painter","baseModel":"SDXL 1.0"}
				]}`)
			case q.Get("modelId") == "42":
				// Empty from /images so lookTool exercises the /models/{id} fallback.
				io.WriteString(w, `{"items":[]}`)
			case q.Get("modelVersionId") == "99":
				io.WriteString(w, `{"items":[{"id":20,"url":"https://image.civitai.com/key/c/original=true/20.png","type":"image","nsfwLevel":1,"username":"maker","baseModel":"Flux.1 D","meta":{"prompt":"sandstone cliffs at dusk"}}]}`)
			default:
				io.WriteString(w, `{"items":[]}`)
			}
		case "/models/42":
			io.WriteString(w, `{"id":42,"name":"Coastal Ink","type":"LORA","nsfw":false,"creator":{"username":"inksmith"},"modelVersions":[{"id":420,"name":"v1","baseModel":"SDXL 1.0","images":[{"id":30,"url":"https://image.civitai.com/key/d/30.png","nsfwLevel":1},{"id":31,"url":"https://image.civitai.com/key/e/31.png","nsfwLevel":8}]}]}`)
		case "/model-versions/501":
			io.WriteString(w, `{"id":501,"modelId":50,"name":"v2","baseModel":"SDXL 1.0","model":{"name":"Sea Mist LoRA","type":"LORA","nsfw":false}}`)
		default:
			http.NotFound(w, r)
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
	defer files.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	account.Access.Features = map[string]bool{}
	s := &service{
		Services: plugin.Services{Store: db, Media: files, Context: context.Background()},
		client:   client,
		cache:    &answers{entries: map[string]answer{}},
		download: &http.Client{Transport: pictures{picture}},
	}

	// By media IDs: keeps safe item, resolves LoRA metadata, filters out high-rating item.
	got, err := s.lookTool(t.Context(), account, json.RawMessage(`{"ids":[10,11]}`))
	if err != nil {
		t.Fatal(err)
	}
	res, ok := got.(plugin.Images)
	if !ok || len(res.Images) != 1 || res.Images[0].MIME != "image/webp" || len(res.Images[0].Data) == 0 {
		t.Fatalf("look by ids returned %+v", got)
	}
	items := res.Value.(map[string]any)["items"].([]lookMedia)
	if len(items) != 1 || items[0].ID != 10 || items[0].Model != "HorizonXL" || items[0].BaseModel != "SDXL 1.0" ||
		!strings.Contains(items[0].Prompt, "coastal lighthouse") || len(items[0].LoRAs) != 1 ||
		items[0].LoRAs[0].Name != "Sea Mist LoRA" || items[0].LoRAs[0].VersionID != 501 || items[0].LoRAs[0].Weight != 0.7 {
		t.Fatalf("unexpected look metadata: %+v", items)
	}

	// By model ID with fallback to /models/{id}: respects rating filter on version images.
	got, err = s.lookTool(t.Context(), account, json.RawMessage(`{"model":42}`))
	if err != nil {
		t.Fatal(err)
	}
	res = got.(plugin.Images)
	items = res.Value.(map[string]any)["items"].([]lookMedia)
	if len(items) != 1 || items[0].ID != 30 || items[0].BaseModel != "SDXL 1.0" || len(res.Images) != 1 {
		t.Fatalf("look by model fallback returned %+v (%d images)", items, len(res.Images))
	}

	// By version ID: returns version's media and preview.
	got, err = s.lookTool(t.Context(), account, json.RawMessage(`{"version":99}`))
	if err != nil {
		t.Fatal(err)
	}
	res = got.(plugin.Images)
	items = res.Value.(map[string]any)["items"].([]lookMedia)
	if len(items) != 1 || items[0].ID != 20 || items[0].BaseModel != "Flux.1 D" || len(res.Images) != 1 {
		t.Fatalf("look by version returned %+v (%d images)", items, len(res.Images))
	}

	// Validation: rejects empty, conflicting modes, and >6 IDs.
	for _, bad := range []string{`{}`, `{"ids":[10],"model":42}`, `{"ids":[1,2,3,4,5,6,7]}`} {
		if _, err := s.lookTool(t.Context(), account, json.RawMessage(bad)); err == nil {
			t.Errorf("lookTool(%s) succeeded, want error", bad)
		}
	}
}

func TestCivitaiInstallToolAllowsChatWithConfirmation(t *testing.T) {
	t.Parallel()
	s := &service{}
	tools := s.tools()
	install := tools["civitai_install"]
	if install.MCPOnly || !install.Admin || !install.Mutates || install.Asks == nil {
		t.Fatalf("civitai_install flags = %+v", install)
	}
	if !install.Asks(json.RawMessage(`{"action":"install","version":42}`)) {
		t.Fatal("civitai_install should ask for confirmation before installing")
	}
	if install.Asks(json.RawMessage(`{"action":"check_updates"}`)) {
		t.Fatal("civitai_install check_updates should run without confirmation")
	}
	look := tools["civitai_look"]
	if !look.ReturnsImages || look.MCPOnly || look.Mutates || look.Admin {
		t.Fatalf("civitai_look flags = %+v", look)
	}
	if !install.Allowed(store.Account{Role: store.Administrator}) || install.Allowed(store.Account{Role: store.User}) {
		t.Fatal("civitai_install should be administrator-only")
	}
}
