package civitai

import (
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
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/plugins/civitai/migrations"
	"github.com/maxexcloo/studio/internal/plugins/civitai/saves"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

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
	if err := db.MigratePlugin(t.Context(), "civitai", migrations.Files); err != nil {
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
	account, err := db.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	s := newService(plugin.Services{Store: db, Media: files, Context: context.Background(), Publish: events.New().Publish, Enabled: func(string) bool { return false }}, client, "")
	s.site.Download = &http.Client{Transport: civitaitest.Pictures{PNG: picture}}
	if _, err := s.saves.ChangeBookmarks(t.Context(), account, saves.BookmarkChange{Items: []saves.BookmarkEdit{{Kind: "media", ID: 5}}}); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "/media/5/import", nil)
	r.SetPathValue("id", "5")
	plugin.HandleStatus(201, s.saves.ImportMedia).Serve(w, r, account)
	if w.Code != 201 {
		t.Fatalf("import answered %d: %s", w.Code, w.Body)
	}
	var saved items.Media
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	var params struct {
		Source     string
		ModelName  string `json:"model_name"`
		Generation madewith.Generation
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
	if all := answer.([]saves.Imported); len(all) != 2 || all[0] != (saves.Imported{ID: 5, MediaID: saved.ID}) || all[1] != (saves.Imported{ID: 6, Error: "Civitai media not found"}) {
		t.Fatalf("imported several = %+v", all)
	}
}
