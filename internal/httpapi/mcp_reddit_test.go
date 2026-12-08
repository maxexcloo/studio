package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
)

func TestMCPImportsAWholeRedditPostFromItsLink(t *testing.T) {
	thread, err := os.ReadFile("../plugins/reddit/testdata/post.rss")
	if err != nil {
		t.Fatal(err)
	}
	picture, err := os.ReadFile("../radiancefake/testdata/image.png")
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
	t.Setenv("STUDIO_TEST_SIGNING", strings.Repeat("test", 8))
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"reddit": {Enabled: true, Settings: map[string]any{"redlib-url": redlib.URL}}})
	token := readJSON[struct{ Token string }](t, request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(link string) toolReply {
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"import","arguments":{"url":%q}}}`, link)
		return readJSON[struct{ Result toolReply }](t, request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	reply := call("https://www.reddit.com/r/pics/comments/1ybrmel/oc_two_shadows_in_the_sky/")
	var imported struct {
		Items []struct{ Media struct{ ID int64 } }
	}
	if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &imported) != nil || len(imported.Items) != 2 {
		t.Fatalf("import = %+v", reply)
	}
	item, err := f.db.Media(t.Context(), 1, imported.Items[0].Media.ID)
	if err != nil || item.Origin != "reddit" || item.SetID != "reddit:1ybrmel" || item.OriginDetail != "r/pics" {
		t.Fatalf("imported %+v: %v", item, err)
	}
	if missing := call("https://www.reddit.com/r/pics/comments/zzz999/"); !missing.IsError {
		t.Fatalf("a post Redlib doesn't have imported: %+v", missing)
	}
}
