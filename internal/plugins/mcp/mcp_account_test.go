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
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// An MCP client changes the preferences meant for it, manages users and groups as Settings does and
// reads the jobs its own conversation asked for.
func TestMCPPreferencesAccountsAndConversationQueue(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", "X-Studio-Conversation-Id": "first"}
	call := func(name, arguments string, target any) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if target != nil {
			if reply.IsError {
				t.Fatalf("%s failed: %+v", name, reply)
			}
			if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
				t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
			}
		}
		return reply
	}

	apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatDraft":"half a thought"}`, nil, 200).Body.Close()
	var changed struct{ Preferences map[string]any }
	call("set_preferences", `{"changes":{"enterToGenerate":false,"imageCount":2,"upscaleSize":"2x"}}`, &changed)
	if changed.Preferences["enterToGenerate"] != false || changed.Preferences["imageCount"] != float64(2) || changed.Preferences["chatDraft"] != nil {
		t.Fatalf("changed preferences: %+v", changed)
	}
	if reply := call("set_preferences", `{"changes":{"chatDraft":"x"}}`, nil); !reply.IsError || !strings.Contains(reply.Content[0].Text, "tileCaptions") {
		t.Fatalf("a preference the app keeps should be refused with the ones to change: %+v", reply)
	}

	other, err := f.DB.Accounts.SignIn(t.Context(), "fixture user", "A User", false)
	if err != nil {
		t.Fatal(err)
	}
	type admin struct {
		Accounts []accounts.AdminAccount
		Groups   []accounts.Group
	}
	var state admin
	call("accounts", `{"action":"save_group","group":{"id":"spare","name":"Spare"}}`, &state)
	call("accounts", fmt.Sprintf(`{"action":"set_user","account":%d,"disabled":true}`, other.ID), &state)
	if len(state.Accounts) != 2 || !state.Accounts[1].Disabled {
		t.Fatalf("the user should be disabled: %+v", state.Accounts)
	}
	for tool, refused := range map[string]string{"accounts": `{"action":"set_user","account":1,"disabled":true}`, "delete_account": `{"account":1}`} {
		if reply := call(tool, refused, nil); !reply.IsError {
			t.Fatalf("%s %s should be refused: %+v", tool, refused, reply)
		}
	}
	var work settings.WorkOverrides
	call("accounts", fmt.Sprintf(`{"action":"set_work","account":%d,"work":{"imageCount":3}}`, other.ID), &work)
	if work.ImageCount == nil || *work.ImageCount != 3 {
		t.Fatalf("set_work should set the account's own count: %+v", work)
	}
	var held struct{ Paused bool }
	call("maintenance", `{"action":"pause_service","service":"video"}`, &held)
	call("maintenance", `{"action":"resume_service","service":"video"}`, &held)
	if held.Paused {
		t.Fatalf("the video service should be resumed: %+v", held)
	}
	call("delete_account", fmt.Sprintf(`{"account":%d,"gallery":true}`, other.ID), &struct{ Removed int64 }{})
	// Deleting is its own destructive tool, so the everyday one refuses it.
	for _, refused := range []string{fmt.Sprintf(`{"action":"delete_user","account":%d}`, other.ID), `{"action":"delete_group","group_id":"spare"}`} {
		if reply := call("accounts", refused, nil); !reply.IsError {
			t.Fatalf("accounts %s should be refused: %+v", refused, reply)
		}
	}
	if reply := call("delete_account", fmt.Sprintf(`{"group_id":%q}`, *state.Accounts[1].GroupID), nil); !reply.IsError {
		t.Fatalf("a group in use should not be deleted: %+v", reply)
	}
	call("delete_account", fmt.Sprintf(`{"account":%d}`, other.ID), &state)
	call("delete_account", `{"group_id":"spare"}`, &state)
	if len(state.Accounts) != 1 || len(state.Groups) != 1 {
		t.Fatalf("the user and the spare group should be gone: %+v", state)
	}

	events := apitest.Stream(t, f, "")
	call("generate", fmt.Sprintf(`{"prompt":"a gum tree","models":[%q]}`, radiancefake.ImageModel), &struct{}{})
	apitest.EventOf(t, events, "job.done")
	var titled struct{ Jobs []struct{ ID int64 } }
	call("generate", fmt.Sprintf(`{"prompts":["a wattle","a banksia"],"titles":["Wattle","Banksia"],"models":[%q],"count":1}`, radiancefake.ImageModel), &titled)
	apitest.EventOf(t, events, "job.done")
	apitest.EventOf(t, events, "job.done")
	for i, want := range []string{"Wattle", "Banksia"} {
		done, err := f.DB.Jobs.Job(t.Context(), 1, titled.Jobs[i].ID)
		if err != nil {
			t.Fatal(err)
		}
		if item, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID); err != nil || item.Title != want {
			t.Fatalf("each prompt's result should take its own title: %q, want %q (%v)", item.Title, want, err)
		}
	}
	// Mismatched titles apply to matching indices rather than rejecting a whole batch.
	if reply := call("generate", `{"prompts":["a wattle","a banksia"],"titles":["Wattle"],"dry_run":true}`, nil); reply.IsError {
		t.Fatalf("short titles list should not reject batch: %+v", reply)
	}
	var mine, theirs struct{ Jobs []jobs.Job }
	call("queue", `{"chat":true}`, &mine)
	headers["X-Studio-Conversation-Id"] = "second"
	call("queue", `{"chat":true}`, &theirs)
	if len(mine.Jobs) != 3 || len(theirs.Jobs) != 0 {
		t.Fatalf("a conversation should list only its own jobs: %d and %d", len(mine.Jobs), len(theirs.Jobs))
	}
}
