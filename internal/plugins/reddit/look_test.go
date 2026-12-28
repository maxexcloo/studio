package reddit

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func testRedditService(t *testing.T, blocked map[string]bool) (*service, store.Account) {
	t.Helper()
	thread, err := os.ReadFile("testdata/post.rss")
	if err != nil {
		t.Fatal(err)
	}
	picture, err := os.ReadFile("../../radiancefake/testdata/image.png")
	if err != nil {
		t.Fatal(err)
	}
	redlib := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/comments/1ybrmel.rss" || r.URL.Path == "/r/pics/comments/1ybrmel.rss":
			w.Header().Set("Content-Type", "application/rss+xml")
			w.Write(thread)
		case r.URL.Path == "/comments/second1.rss":
			w.Header().Set("Content-Type", "application/rss+xml")
			w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item><title>Harbour Dusk</title><link>https://redlib.example/r/earthporn/comments/second1/harbour/</link><author>photographer</author><pubDate>Mon, 2 Jan 2026 15:04:05 +0000</pubDate><content:encoded><![CDATA[<img src="https://redlib.example/img/harbour.png"/><div class="md"><p>Prompt: golden harbour dusk over calm water</p></div>]]></content:encoded></item></channel></rss>`))
		case strings.HasPrefix(r.URL.Path, "/img/"), strings.HasPrefix(r.URL.Path, "/preview/"):
			w.Header().Set("Content-Type", "image/png")
			w.Write(picture)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(redlib.Close)

	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	files, err := media.New(filepath.Join(dir, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { files.Close() })
	migrations, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(t.Context(), "reddit", migrations); err != nil {
		t.Fatal(err)
	}
	client, err := remote.New(redlib.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	if blocked == nil {
		blocked = map[string]bool{}
	}
	s := &service{
		Services: plugin.Services{Store: db, Media: files, Context: context.Background(), Publish: events.New().Publish, Enabled: func(string) bool { return false }},
		client:   client,
		files:    redlib.Client(),
		redgifs:  newRedgifs(),
		blocked:  blocked,
	}
	return s, account
}

func TestRedditLookSinglePostAndMultiplePosts(t *testing.T) {
	t.Parallel()
	s, account := testRedditService(t, map[string]bool{"blockedsub": true})

	tool := s.tools()["reddit_look"]
	if !tool.ReturnsImages || tool.MCPOnly || tool.Mutates || tool.Admin {
		t.Fatalf("reddit_look flags = %+v", tool)
	}

	// Single post without indices returns both images from post.rss with metadata.
	got, err := s.lookTool(t.Context(), account, json.RawMessage(`{"id":"1ybrmel","subreddit":"pics"}`))
	if err != nil {
		t.Fatal(err)
	}
	res, ok := got.(plugin.Images)
	if !ok || len(res.Images) != 2 || res.Images[0].MIME != "image/webp" || len(res.Images[0].Data) == 0 {
		t.Fatalf("reddit_look single post returned %+v", got)
	}
	posts := res.Value.(map[string]any)["posts"].([]lookPost)
	if len(posts) != 1 || posts[0].ID != "1ybrmel" || posts[0].Subreddit != "pics" || posts[0].MediaCount != 2 || len(posts[0].Media) != 2 {
		t.Fatalf("unexpected lookPost: %+v", posts)
	}

	// Single post with explicit indices returns only the chosen index.
	got, err = s.lookTool(t.Context(), account, json.RawMessage(`{"id":"1ybrmel","subreddit":"pics","indices":[1]}`))
	if err != nil {
		t.Fatal(err)
	}
	res = got.(plugin.Images)
	posts = res.Value.(map[string]any)["posts"].([]lookPost)
	if len(res.Images) != 1 || len(posts[0].Media) != 1 || posts[0].Media[0].Index != 1 {
		t.Fatalf("reddit_look with indices returned %+v (%d images)", posts, len(res.Images))
	}

	// Multiple post IDs returns first image of each available post and preserves errors on missing ones.
	got, err = s.lookTool(t.Context(), account, json.RawMessage(`{"ids":["1ybrmel","second1","missing9"]}`))
	if err != nil {
		t.Fatal(err)
	}
	res = got.(plugin.Images)
	posts = res.Value.(map[string]any)["posts"].([]lookPost)
	if len(posts) != 3 || len(res.Images) != 2 || posts[1].Title != "Harbour Dusk" ||
		!strings.Contains(posts[1].Prompt, "golden harbour dusk") || posts[2].Error == "" {
		t.Fatalf("reddit_look multi-post returned %+v (%d images)", posts, len(res.Images))
	}

	// Invalid arguments are refused.
	for _, bad := range []string{`{}`, `{"id":"1ybrmel","ids":["second1"]}`, `{"ids":["1ybrmel"],"indices":[0]}`, `{"id":"1ybrmel","indices":[5]}`} {
		if _, err := s.lookTool(t.Context(), account, json.RawMessage(bad)); err == nil {
			t.Errorf("lookTool(%s) succeeded, want error", bad)
		}
	}
}

func TestRedditSaveImportSingleIndexAndWholePost(t *testing.T) {
	t.Parallel()
	s, account := testRedditService(t, nil)

	// Explicit index preserves single-item import and return shape.
	one, err := s.saveTool(t.Context(), account, json.RawMessage(`{"action":"import","id":"1ybrmel","subreddit":"pics","index":1}`))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(one)
	if err != nil {
		t.Fatal(err)
	}
	var single store.Media
	if err := json.Unmarshal(raw, &single); err != nil || single.ID == 0 || single.Origin != "reddit" || single.Verdict != "neutral" {
		t.Fatalf("single index import returned %s (%v)", raw, err)
	}
	// A rating the account gave stays; the rest of a post liked since arrive liked, without teaching Taste again.
	for _, verdict := range []string{"hide", "neutral"} {
		if _, err := s.Store.Verdict(t.Context(), account.ID, single.ID, &verdict); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.save(t.Context(), account, saveForm{place: place{Kind: "post", ID: "1ybrmel"}}); err != nil {
		t.Fatal(err)
	}

	// Omitting index on a multi-image post imports every media item into the post's set.
	all, err := s.saveTool(t.Context(), account, json.RawMessage(`{"action":"import","id":"1ybrmel","subreddit":"pics"}`))
	if err != nil {
		t.Fatal(err)
	}
	items := all.(map[string]any)["items"].([]store.Media)
	if len(items) != 2 || items[0].ID == 0 || items[1].ID != single.ID || items[0].SetID == nil || *items[0].SetID != *items[1].SetID {
		t.Fatalf("whole post import returned %+v", items)
	}
	if items[0].Verdict != "star" || items[1].Verdict != "neutral" {
		t.Fatalf("a liked post's media arrived %q and %q", items[0].Verdict, items[1].Verdict)
	}
	var teaches bool
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT teaches FROM media_verdicts WHERE media_id=?", items[0].ID).Scan(&teaches)
	}); err != nil || teaches {
		t.Fatalf("the brought like teaches = %v (%v)", teaches, err)
	}
}
