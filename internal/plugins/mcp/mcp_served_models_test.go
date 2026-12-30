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
)

// A model name Radiance doesn't serve is refused before anything queues, and a stored default it
// no longer serves gives way to one it does.
func TestMCPGenerateRunsOnlyOnServedModels(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	for _, arguments := range []string{`{"prompt":"a gum tree","models":["fixture"]}`, `{"prompt":"a gum tree","models":["no-such-model"]}`} {
		reply := call("generate", arguments)
		jobs, err := f.DB.Jobs.ListJobs(t.Context(), 1, 0, 1<<62, 5)
		if strings.Contains(arguments, "no-such") {
			if !reply.IsError || !strings.Contains(reply.Content[0].Text, "no-such-model") || len(jobs) != 1 || err != nil {
				t.Fatalf("an unserved model should be refused and queue nothing: %+v %v %v", reply, jobs, err)
			}
			continue
		}
		// A loose name several models share runs on one of them.
		if reply.IsError || len(jobs) != 1 || err != nil {
			t.Fatalf("a shared name should run on a served model: %+v %v %v", reply, jobs, err)
		}
	}
	if saved := apitest.ReadJSON[struct{ ImageModel string }](t, apitest.Request(t, f, "PATCH", "/api/preferences", `{"imageModel":"renamed-away"}`, nil, 200)); saved.ImageModel != "renamed-away" {
		t.Fatalf("the default wasn't saved: %+v", saved)
	}
	reply := call("generate", `{"prompt":"a creek"}`)
	var queued struct {
		Jobs []struct{ Model, Fallback string }
	}
	if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &queued) != nil || len(queued.Jobs) != 1 || queued.Jobs[0].Model == "renamed-away" ||
		!strings.HasPrefix(queued.Jobs[0].Fallback, "Switched to ") {
		t.Fatalf("a stale default should give way to a served model and say so: %+v", reply)
	}
}
