package assistant_test

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/storyboard"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestMain(m *testing.M) { apitest.Main(m) }

// The assistant writes and reads images with Chat off, on a database Chat never ran on, and turning
// Chat on later keeps what it wrote.
func TestTheAssistantWorksWithChatOff(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	dir := t.TempDir()
	studio := func(chatOn bool) apitest.Fixture {
		return apitest.PluginStudioIn(t, dir, upstream.URL,
			map[string]plugin.Plugin{"chat": chat.Plugin{}, "mcp": mcp.Plugin{}, "storyboard": storyboard.Plugin{}},
			map[string]config.Plugin{"chat": {Enabled: chatOn}, "storyboard": {Enabled: true},
				"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	}
	f := studio(false)
	apitest.Request(t, f, "GET", "/api/plugins/chat/conversations", "", nil, 404).Body.Close()
	events := apitest.Stream(t, f, "")
	listed := apitest.ReadJSON[struct{ Default string }](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
	if listed.Default != radiancefake.ChatModel {
		t.Fatalf("the default text model: %q", listed.Default)
	}
	draft := apitest.ReadJSON[struct{ Text string }](t, apitest.Request(t, f, "POST", "/api/assistant",
		`{"action":"rewrite","model":"`+radiancefake.ChatModel+`","prompt":"a gum tree"}`, nil, 200))
	if draft.Text == "" {
		t.Fatal("no prompt was written")
	}

	// A job's Enhance is written before it runs.
	queued := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:reply {\"text\":\"a tall gum tree\"}","enhance":"improve:tidy"}}`, nil, 202))
	apitest.EventOf(t, events, "job.done")
	var sent string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT settings->>'$.sent' FROM media WHERE job_id=?", queued.ID).Scan(&sent)
	}); err != nil || sent != "a tall gum tree" {
		t.Fatalf("the enhanced prompt: %q, %v", sent, err)
	}

	upload, err := f.Files.Ingest(t.Context(), "", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png", Origin: "upload", Width: 1200, Height: 800},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))})
	if err != nil {
		t.Fatal(err)
	}
	found := apitest.ReadJSON[struct{ Status string }](t, apitest.Request(t, f, "POST", "/api/assistant/inspect",
		fmt.Sprintf(`{"mediaId":%d,"fault":"the branch is cut short"}`, upload.ID), nil, 200))
	if found.Status != "found" {
		t.Fatalf("inspected: %+v", found)
	}
	recreate := fmt.Sprintf("/api/assistant/recreate/%d?model=%s", upload.ID, radiancefake.ImageModel)
	type recreation struct{ Prompt, Error string }
	apitest.Request(t, f, "GET", recreate, "", nil, 202).Body.Close()
	var written recreation
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.recreation").Data, &written); err != nil || written.Error != "" || written.Prompt == "" {
		t.Fatalf("recreation: %+v, %v", written, err)
	}

	board := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/storyboard/storyboards", `{"brief":"A ferry leaves at dawn"}`, nil, 201))
	shots := apitest.ReadJSON[struct{ Shots []struct{ Prompt string } }](t, apitest.Request(t, f, "POST",
		fmt.Sprintf("/api/plugins/storyboard/storyboards/%d/write", board.ID), `{"count":3}`, nil, 200)).Shots
	if len(shots) != 3 || shots[0].Prompt == "" {
		t.Fatalf("a storyboard's shots: %+v", shots)
	}

	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).Token
	headers := map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	offered := map[string]bool{}
	for _, tool := range apitest.ReadJSON[struct {
		Result struct{ Tools []struct{ Name string } }
	}](t, apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, headers, 200)).Result.Tools {
		offered[tool.Name] = true
	}
	for _, name := range []string{"animate", "draft_guide", "edit", "ideas", "inspect_image", "moodboard", "more_like_this", "recreate_prompt", "rewrite_prompt", "suggest_loras", "suggest_negative", "suggest_prompt", "write_character"} {
		if !offered[name] {
			t.Errorf("MCP doesn't offer %s", name)
		}
	}
	if offered["chat_presets"] {
		t.Error("MCP offers Chat's presets with Chat off")
	}
	rewritten := apitest.ReadJSON[struct{ Result struct{ IsError bool } }](t, apitest.Request(t, f, "POST", "/mcp",
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"rewrite_prompt","arguments":{"prompt":"a gum tree"}}}`, headers, 200))
	if rewritten.Result.IsError {
		t.Error("rewrite_prompt failed")
	}

	f.Stop()
	f = studio(true)
	kept := apitest.ReadJSON[recreation](t, apitest.Request(t, f, "GET", recreate, "", nil, 200))
	if kept != written {
		t.Fatalf("with Chat on: %+v, want %+v", kept, written)
	}
	apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"model":""}`, nil, 201).Body.Close()
}
