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
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

func TestMCPImportsAWholeRedditPostFromItsLink(t *testing.T) {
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
		case r.URL.Path == "/r/pics/comments/1ybrmel.rss":
			w.Write(thread)
		case strings.HasPrefix(r.URL.Path, "/img/"):
			w.Write(picture)
		default:
			http.NotFound(w, r)
		}
	}))
	defer redlib.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"reddit": {Enabled: true, Settings: map[string]any{"redlib-url": redlib.URL}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(link string) apitest.ToolReply {
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"import","arguments":{"url":%q}}}`, link)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	reply := call("https://www.reddit.com/r/pics/comments/1ybrmel/oc_two_shadows_in_the_sky/")
	var imported struct {
		Items []struct{ Media struct{ ID int64 } }
	}
	if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &imported) != nil || len(imported.Items) != 2 {
		t.Fatalf("import = %+v", reply)
	}
	item, err := f.DB.Items.Media(t.Context(), 1, imported.Items[0].Media.ID)
	if err != nil || item.Origin != "reddit" || apitest.SetName(t, f, item.SetID) != "reddit:1ybrmel" || item.OriginDetail != "r/pics" {
		t.Fatalf("imported %+v: %v", item, err)
	}
	if missing := call("https://www.reddit.com/r/pics/comments/zzz999/"); !missing.IsError {
		t.Fatalf("a post Redlib doesn't have imported: %+v", missing)
	}
}

func TestRedditImportsTakeThePostAsRedlibShowsIt(t *testing.T) {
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
		case strings.HasSuffix(r.URL.Path, "/comments/1ybrmel.rss"):
			w.Write(thread)
		case strings.HasPrefix(r.URL.Path, "/img/"):
			w.Write(picture)
		default:
			io.WriteString(w, `<div id="sub_meta"><p id="sub_name">r/pics</p></div>`)
		}
	}))
	defer redlib.Close()
	studio := func(blocked ...any) apitest.Fixture {
		return apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"reddit": reddit.Plugin{}},
			map[string]config.Plugin{"reddit": {Enabled: true, Settings: map[string]any{"redlib-url": redlib.URL, "blocked-subreddits": blocked}}})
	}
	const path = "/api/plugins/reddit/posts/1ybrmel/import"
	open := studio()
	item := apitest.ReadJSON[struct{ Title, OriginDetail string }](t, apitest.Request(t, open, "POST", path, `{"index":1,"subreddit":"birds"}`, nil, 201))
	if item.OriginDetail != "r/pics" || item.Title == "" {
		t.Fatalf("an import should name the post's own subreddit and title: %+v", item)
	}
	apitest.Request(t, open, "POST", path, `{"index":2}`, nil, 400).Body.Close()
	apitest.Request(t, open, "GET", "/api/plugins/reddit/subreddits/pics/status", "", nil, 200).Body.Close()

	// A blocked subreddit's post neither imports nor answers whether it lists, whatever subreddit is named.
	closed := studio("Pics")
	apitest.Request(t, closed, "POST", path, `{"index":0,"subreddit":"birds"}`, nil, 404).Body.Close()
	apitest.Request(t, closed, "GET", "/api/plugins/reddit/subreddits/pics/status", "", nil, 404).Body.Close()
}
