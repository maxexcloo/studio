package mcp_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

// An MCP client browses Civitai and Reddit and saves from them as their screens do.
func TestMCPBrowsesAndSavesFromCivitaiAndReddit(t *testing.T) {
	t.Parallel()
	thread, err := os.ReadFile("../reddit/testdata/post.rss")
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
			w.Write(thread)
		case strings.HasPrefix(r.URL.Path, "/img/"):
			w.Write(picture)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(redlib.Close)
	civitaiAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" || r.URL.Query().Get("limit") != "20" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"items":[{"id":42,"name":"Fixture","type":"LORA","creator":{"username":"maker"},"modelVersions":[{"id":11,"baseModel":"SDXL 1.0"}]}]}`)
	}))
	t.Cleanup(civitaiAPI.Close)
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "civitai": civitai.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"civitai": {Enabled: true, Settings: map[string]any{"url": civitaiAPI.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"reddit":  {Enabled: true, Settings: map[string]any{"redlib-url": redlib.URL}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string, target any) {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if reply.IsError {
			t.Fatalf("%s %s failed: %+v", name, arguments, reply)
		}
		if target != nil {
			if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
				t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
			}
		}
	}

	var models struct {
		Items []struct {
			ID       int64
			Creator  string
			Versions []struct{ BaseModel string }
		}
	}
	call("civitai", `{"action":"models","kind":"lora"}`, &models)
	if len(models.Items) != 1 || models.Items[0].Creator != "maker" || models.Items[0].Versions[0].BaseModel != "SDXL 1.0" {
		t.Fatalf("models: %+v", models)
	}
	var list struct{ ID int64 }
	call("civitai_save", `{"action":"create_list","name":"Gum Trees"}`, &list)
	var saved struct {
		Items []struct {
			Kind  string
			ID    int64
			Note  string
			Lists []int64
		}
	}
	call("civitai_save", fmt.Sprintf(`{"action":"like","kind":"model","ids":[42],"note":"Try at 0.6","add":%d}`, list.ID), &saved)
	if len(saved.Items) != 0 {
		t.Fatalf("liking listed every like: %+v", saved)
	}
	call("civitai", `{"action":"liked"}`, &saved)
	if len(saved.Items) != 1 || saved.Items[0].ID != 42 || saved.Items[0].Note != "Try at 0.6" || len(saved.Items[0].Lists) != 1 || saved.Items[0].Lists[0] != list.ID {
		t.Fatalf("bookmarks: %+v", saved)
	}
	var places struct{ Items []struct{ Kind, Key string } }
	call("civitai_save", `{"action":"save","kind":"creator","username":"maker"}`, &places)
	if len(places.Items) != 1 || places.Items[0].Kind != "creator" || places.Items[0].Key != "maker" {
		t.Fatalf("places: %+v", places)
	}

	call("reddit_save", `{"action":"like","id":"1ybrmel","list":"Skies"}`, nil)
	var bookmarks struct {
		Items []struct {
			List, Kind, ID string
			Post           struct{ Media []struct{ Kind string } }
		}
	}
	call("reddit", `{"action":"liked"}`, &bookmarks)
	if len(bookmarks.Items) != 1 || bookmarks.Items[0].List != "Skies" || len(bookmarks.Items[0].Post.Media) != 2 {
		t.Fatalf("reddit bookmarks: %+v", bookmarks)
	}
	var feeds struct{ Items []struct{ ID, Name string } }
	call("reddit_save", `{"action":"save_feeds","feeds":[{"id":"skies","name":"Skies","subreddits":["pics","r/AustralianPlants"]}]}`, &feeds)
	if len(feeds.Items) != 1 || feeds.Items[0].ID != "skies" {
		t.Fatalf("feeds: %+v", feeds)
	}
	var hidden struct{ Items []struct{ Kind, Key string } }
	call("reddit_save", `{"action":"hide","kind":"subreddit","id":"pics"}`, nil)
	call("reddit", `{"action":"hidden"}`, &hidden)
	if len(hidden.Items) != 1 || hidden.Items[0].Kind != "subreddit" {
		t.Fatalf("reddit hidden: %+v", hidden)
	}
	call("civitai_save", `{"action":"hide","kind":"creator","username":"maker"}`, nil)
	call("civitai", `{"action":"hidden"}`, &hidden)
	if len(hidden.Items) != 1 {
		t.Fatalf("civitai hidden: %+v", hidden)
	}
	var imported struct{ ID int64 }
	call("reddit_save", `{"action":"import","id":"1ybrmel","subreddit":"pics","index":1}`, &imported)
	if item, err := f.DB.Items.Media(t.Context(), 1, imported.ID); err != nil || item.Origin != "reddit" || apitest.SetName(t, f, item.SetID) != "reddit:1ybrmel" {
		t.Fatalf("imported %+v: %v", item, err)
	}
}
