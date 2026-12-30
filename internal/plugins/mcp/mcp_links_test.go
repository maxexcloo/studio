package mcp_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
)

func TestRotatingMCPTokenRevokesSignedLinks(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})

	issued := apitest.ReadJSON[struct {
		ID    string
		Token string
	}](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{
		"Authorization":        "Bearer " + issued.Token,
		"Content-Type":         "application/json",
		"Accept":               "application/json, text/event-stream",
		"MCP-Protocol-Version": "2025-11-25",
	}
	call := func(name, arguments string, target any) {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if reply.IsError || len(reply.Content) == 0 {
			t.Fatalf("%s failed: %+v", name, reply)
		}
		if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
			t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
		}
	}

	var uploaded struct{ Media items.Media }
	call("upload", fmt.Sprintf(`{"content_base64":%q,"filename":"gum.png"}`, apitest.PNG), &uploaded)

	getLinks := func() (mediaPath, exportPath string) {
		t.Helper()
		var items []struct{ File string }
		call("result", fmt.Sprintf(`{"action":"get","ids":[%d]}`, uploaded.Media.ID), &items)
		if len(items) != 1 || !strings.HasPrefix(items[0].File, f.URL+"/mcp/media/") {
			t.Fatalf("result get returned %+v", items)
		}
		var archive struct{ Archive string }
		call("result", fmt.Sprintf(`{"action":"export","ids":[%d]}`, uploaded.Media.ID), &archive)
		if !strings.HasPrefix(archive.Archive, f.URL+"/mcp/export?") {
			t.Fatalf("result export returned %+v", archive)
		}
		return strings.TrimPrefix(items[0].File, f.URL), strings.TrimPrefix(archive.Archive, f.URL)
	}

	guest := f.Guest()
	oldMedia, oldExport := getLinks()
	apitest.Request(t, guest, "GET", oldMedia, "", nil, 200).Body.Close()
	apitest.Request(t, guest, "GET", oldExport, "", nil, 200).Body.Close()

	rotated := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens/"+issued.ID+"/rotate", "", nil, 200))
	apitest.Request(t, guest, "GET", oldMedia, "", nil, 404).Body.Close()
	apitest.Request(t, guest, "GET", oldExport, "", nil, 404).Body.Close()

	headers["Authorization"] = "Bearer " + rotated.Token
	newMedia, newExport := getLinks()
	apitest.Request(t, guest, "GET", newMedia, "", nil, 200).Body.Close()
	apitest.Request(t, guest, "GET", newExport, "", nil, 200).Body.Close()
}
