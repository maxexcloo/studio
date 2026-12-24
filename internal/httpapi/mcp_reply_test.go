package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// A queued run's reply to an MCP client says how much work is ahead, links a page that needs no
// sign-in and carries the model's prompting guide with its first use.
func TestMCPGenerateReplyLinksAPageWithoutSignIn(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "shares": shares.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "shares": {Enabled: true}})
	apitest.Request(t, f, "PUT", "/api/library/items/guides/sdxl", `{"name":"Fixture","data":{"instruction":"Lead with the subject."}}`, nil, 201).Body.Close()
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", "X-Studio-Conversation-Id": "reply"}
	call := func(arguments string) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":%s}}`, arguments)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	type queued struct {
		Jobs    []struct{ ID int64 }
		Ahead   *int
		Link    string
		Gallery string
		Guides  map[string]string
		Dropped []string
	}
	generate := func(arguments string) queued {
		t.Helper()
		reply := call(arguments)
		if reply.IsError {
			t.Fatalf("generate failed: %+v", reply)
		}
		var out queued
		if err := json.Unmarshal([]byte(reply.Content[0].Text), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	events := apitest.Stream(t, f, "")
	first := generate(fmt.Sprintf(`{"prompt":"a gum tree","models":[%q]}`, radiancefake.ImageModel))
	if first.Ahead == nil || first.Gallery != "" || !strings.HasPrefix(first.Link, f.URL+"/share/") || strings.Contains(first.Link, "?") ||
		first.Guides[radiancefake.ImageModel] != "Lead with the subject." {
		t.Fatalf("unexpected queued reply: %+v", first)
	}
	done := apitest.ReadJSONBytes[store.Job](t, apitest.EventOf(t, events, "job.done").Data)
	path := strings.TrimPrefix(first.Link, f.URL)
	response := apitest.Request(t, f.Guest(), "GET", path, "", nil, 200)
	page, _ := io.ReadAll(response.Body)
	response.Body.Close()
	file := fmt.Sprintf("%s/file/%d", strings.Replace(path, "/share/", "/api/shares/", 1), done.Results[0].ID)
	if !strings.Contains(string(page), file) || strings.Contains(string(page), "http-equiv") {
		t.Fatalf("a finished run's page should show its result and stop reloading: %s", page)
	}
	apitest.Request(t, f.Guest(), "GET", file, "", nil, 200).Body.Close()
	// A week on, the link opens nothing.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `UPDATE shares_runs SET created_at=created_at-?`, (7 * 24 * time.Hour).Milliseconds())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f.Guest(), "GET", path, "", nil, 404).Body.Close()
	apitest.Request(t, f.Guest(), "GET", file, "", nil, 404).Body.Close()
	// Another run's link doesn't open this run's result.
	second := generate(fmt.Sprintf(`{"prompt":"a creek","models":[%q],"negative_prompt":"fog"}`, radiancefake.ImageModel))
	if len(second.Guides) != 0 {
		t.Fatalf("a guide should come once per conversation: %+v", second.Guides)
	}
	other := strings.Replace(strings.TrimPrefix(second.Link, f.URL), "/share/", "/api/shares/", 1)
	apitest.Request(t, f.Guest(), "GET", fmt.Sprintf("%s/file/%d", other, done.Results[0].ID), "", nil, 404).Body.Close()

	for _, arguments := range []string{`{"prompt":"make five images of a gum tree"}`, `{"prompts":["[\"a gum tree\", \"a creek\"]"]}`} {
		if reply := call(arguments); !reply.IsError {
			t.Fatalf("%s should be refused, got %+v", arguments, reply)
		}
	}
}
