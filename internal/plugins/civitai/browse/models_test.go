package browse

import (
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
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/migrations"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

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
	if err := db.MigratePlugin(t.Context(), "civitai", migrations.Files); err != nil {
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
	account, err := db.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	account.Access.Features = map[string]bool{}
	picture, err := os.ReadFile("../../../radiancefake/testdata/image.png")
	if err != nil {
		t.Fatal(err)
	}
	from := site.New(plugin.Services{Store: db, Media: files, Context: context.Background()}, client, "")
	from.Download = &http.Client{Transport: civitaitest.Pictures{PNG: picture}}
	s := New(plugin.Services{Store: db, Media: files, Context: context.Background()}, from)

	// ids forwards to Civitai /models?ids=... and applies NSFW filtering + annotate().
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/models?ids=10,20&ids=10", nil)
	plugin.Handle(s.Models).Serve(w, r, account)
	if w.Code != 200 {
		t.Fatalf("models by ids answered %d: %s", w.Code, w.Body)
	}
	if len(seenQueries) != 1 || !strings.HasPrefix(seenQueries[0], "ids=10,20&") {
		t.Fatalf("unexpected Civitai query: %v", seenQueries)
	}
	var listed struct{ Items []Model }
	if err := json.Unmarshal(w.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Items) != 1 || listed.Items[0].ID != 10 || listed.Items[0].Source != "https://civitai.com/models/10" {
		t.Fatalf("expected only safe annotated model 10, got %+v", listed.Items)
	}
	// Saving one more asks Civitai for that one alone.
	plugin.Handle(s.Models).Serve(httptest.NewRecorder(), httptest.NewRequest("GET", "/models?ids=10,20,30", nil), account)
	if len(seenQueries) != 2 || !strings.HasPrefix(seenQueries[1], "ids=30&") {
		t.Fatalf("models already read were asked for again: %v", seenQueries)
	}

}
