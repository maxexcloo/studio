package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// The writer drafts a prompting guide for a model that has none and saves nothing; a model with a
// guide is refused.
func TestMCPDraftsAGuideWithoutSavingIt(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "chat": chat.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "chat": {Enabled: true}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	draft := func() apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"draft_guide","arguments":{"generation_model":%q,"notes":"Lead with the subject."}}}`, radiancefake.ImageModel)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	reply := draft()
	var drafted struct {
		Kind, ID string
		Data     struct{ Instruction string }
	}
	if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &drafted) != nil || drafted.Kind != "guides" || drafted.ID == "" || drafted.Data.Instruction == "" {
		t.Fatalf("drafted guide: %+v", reply)
	}
	path := "/api/library/items/guides/" + drafted.ID
	apitest.Request(t, f, "GET", path, "", nil, 404).Body.Close()
	apitest.Request(t, f, "PUT", path, `{"name":"Fixture","data":{"instruction":"Lead with the subject."}}`, nil, 201).Body.Close()
	if reply := draft(); !reply.IsError {
		t.Fatalf("a model with a guide should be refused: %+v", reply)
	}
}
