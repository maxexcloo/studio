package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// chat_presets saves, renames and deletes an account's own presets, keeping what a change leaves out,
// and those offered to everyone only for an administrator.
func TestChatPresetsTool(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "mcp": mcp.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(arguments string) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"chat_presets","arguments":%s}}`, arguments)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	list := func() (own, everyone []settings.ChatPreset) {
		t.Helper()
		reply := call(`{"action":"list"}`)
		var out struct{ Own, Everyone []settings.ChatPreset }
		if err := json.Unmarshal([]byte(reply.Content[0].Text), &out); err != nil || reply.IsError {
			t.Fatalf("list answered %+v: %v", reply, err)
		}
		return out.Own, out.Everyone
	}
	does := func(arguments string) {
		t.Helper()
		if reply := call(arguments); reply.IsError {
			t.Fatalf("%s failed: %+v", arguments, reply)
		}
	}
	refuses := func(arguments string) {
		t.Helper()
		if reply := call(arguments); !reply.IsError {
			t.Fatalf("%s was not refused: %+v", arguments, reply)
		}
	}

	refuses(`{"action":"save","name":"Helper"}`)
	does(`{"action":"save","name":"Helper","model":"fixture-chat","instructions":"Answer in one line."}`)
	does(`{"action":"save","name":"helper","rename":"Brief Helper","thinking":"low"}`)
	does(`{"action":"save","name":"Shared","model":"fixture-chat","everyone":true}`)
	own, everyone := list()
	if len(own) != 1 || own[0].Name != "Brief Helper" || own[0].Model != "fixture-chat" || own[0].Instructions != "Answer in one line." || own[0].Thinking != "low" {
		t.Fatalf("own presets: %+v", own)
	}
	if len(everyone) != 1 || everyone[0].Name != "Shared" {
		t.Fatalf("everyone's presets: %+v", everyone)
	}

	// Sampling and a fallback are kept until changed or cleared, and every preset lists by its ID.
	does(`{"action":"save","name":"Brief Helper","temperature":0,"top_p":0.9,"fallback_model":"fixture-chat"}`)
	does(`{"action":"save","name":"Brief Helper","variety":"low"}`)
	if own, _ = list(); own[0].Temperature == nil || *own[0].Temperature != 0 || own[0].TopP == nil || *own[0].TopP != 0.9 || own[0].FallbackModel != "fixture-chat" {
		t.Fatalf("a change should keep the sampling and fallback: %+v", own[0])
	}
	if text := call(`{"action":"list"}`).Content[0].Text; !strings.Contains(text, `"preset:own:Brief Helper"`) || !strings.Contains(text, `"preset:everyone:Shared"`) {
		t.Fatalf("presets should list their IDs: %s", text)
	}
	does(`{"action":"save","name":"Brief Helper","clear":["temperature","top_p"],"fallback_model":""}`)
	if own, _ = list(); own[0].Temperature != nil || own[0].TopP != nil || own[0].FallbackModel != "" {
		t.Fatalf("cleared fields should be unset: %+v", own[0])
	}
	// So is whether its chats follow guides.
	does(`{"action":"save","name":"Brief Helper","enhance_add_ons":[]}`)
	does(`{"action":"save","name":"Brief Helper","variety":""}`)
	if own, _ = list(); own[0].EnhanceAddOns == nil || len(*own[0].EnhanceAddOns) != 0 {
		t.Fatalf("a change should keep the add-ons: %+v", own[0])
	}
	does(`{"action":"save","name":"Brief Helper","clear":["enhance_add_ons"]}`)
	if own, _ = list(); own[0].EnhanceAddOns != nil {
		t.Fatalf("cleared add-ons should be unset: %+v", own[0])
	}
	does(`{"action":"save","name":"Brief Helper","enhance":"improve:tidy","enhance_add_ons":["negative"]}`)
	if own, _ = list(); own[0].Enhance != "improve:tidy" {
		t.Fatalf("the level should be saved: %+v", own[0])
	}
	does(`{"action":"save","name":"Brief Helper","enhance":"off"}`)
	refuses(`{"action":"save","name":"Brief Helper","enhance_add_ons":[""]}`)
	refuses(`{"action":"save","name":"Brief Helper","temperature":2.5}`)
	refuses(`{"action":"save","name":"Brief Helper","top_p":0}`)
	refuses(`{"action":"save","name":"Brief Helper","clear":["model"]}`)
	refuses(`{"action":"save","name":"Brief Helper","fallback_model":"gone-chat"}`)

	apitest.Exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	refuses(`{"action":"save","name":"Shared","thinking":"high","everyone":true}`)
	refuses(`{"action":"delete","name":"Shared","everyone":true}`)
	refuses(`{"action":"delete","name":"Shared"}`)
	does(`{"action":"delete","name":"Brief Helper"}`)
	if own, everyone = list(); len(own) != 0 || len(everyone) != 1 {
		t.Fatalf("after deleting: %+v %+v", own, everyone)
	}
}
