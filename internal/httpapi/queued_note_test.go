package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/tools"
)

// A tool that changes, animates or makes more of a picture says its work is queued, not made, as generate does.
func TestEveryToolThatQueuesSaysSo(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	headers, item := mcpHeaders(t, f), generated(t, f, "a gum tree beside a red shed")
	for name, arguments := range map[string]string{
		"animate":        fmt.Sprintf(`{"ids":[%d],"generation_model":%q,"prompt":"the branches sway"}`, item.ID, radiancefake.VideoModel),
		"edit":           fmt.Sprintf(`{"id":%d,"change":"Make the shed blue.","area":{"left":10,"top":10,"right":40,"bottom":40}}`, item.ID),
		"more_like_this": fmt.Sprintf(`{"id":%d,"model":"fixture-chat","count":1}`, item.ID),
	} {
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments), headers, 200)).Result
		var said struct {
			Jobs []struct{ ID int64 }
			Note string
		}
		if reply.IsError || len(reply.Content) == 0 || json.Unmarshal([]byte(reply.Content[0].Text), &said) != nil || len(said.Jobs) == 0 || said.Note != tools.NotMade {
			t.Errorf("%s answered %+v", name, reply)
		}
	}
}
