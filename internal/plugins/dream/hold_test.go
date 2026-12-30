package dream_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// An administrator pauses Dream for every account over HTTP and as a tool, which leaves the
// account's own pause as it was; resuming it wakes Dream by itself.
func TestAdministratorPausesDreamForEveryone(t *testing.T) {
	t.Parallel()
	var made atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			dreamModels(w)
		case "/admin/fleet":
			dreamFleet(w)
		case "/v1/images/generations":
			made.Add(1)
			io.Copy(io.Discard, r.Body)
			dreamImage(w)
		case "/v1/chat/completions":
			dreamWriter(w, r)
		case "/v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1, "daily-limit-videos": 0, "idle-minutes": 0}},
		"taste": {Enabled: true},
		"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
	}), "fixture-image-a", "fixture-image-b")
	likedImage(t, f)
	own := made.Load()
	hold := func(paused bool) jobs.QueueState {
		t.Helper()
		return apitest.ReadJSON[jobs.QueueState](t, apitest.Request(t, f, "PUT", "/api/admin/queue/dream", fmt.Sprintf(`{"paused":%t}`, paused), nil, 200))
	}
	type dreamState struct {
		Paused, Held  bool
		Status, Error string
	}
	state := func() dreamState {
		t.Helper()
		return apitest.ReadJSON[dreamState](t, apitest.Request(t, f, "GET", dreamAPI+"/state", "", nil, 200))
	}
	if got := hold(true); !got.DreamHeld || got.Held || got.Paused {
		t.Fatalf("pausing Dream answered %+v", got)
	}
	if got := state(); !got.Paused || !got.Held {
		t.Fatalf("the account's own pause didn't stay: %+v", got)
	}
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	if got := state(); got != (dreamState{Held: true, Status: "paused", Error: "Paused by an Administrator"}) {
		t.Fatalf("an account that runs Dream reads %+v while it is paused for everyone", got)
	}

	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).Token
	call := func(action string) string {
		t.Helper()
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"control_queue","arguments":{"action":%q}}}`, action),
			map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}, 200)).Result
		raw, _ := json.Marshal(reply)
		if reply.IsError {
			t.Fatalf("%s: %s", action, raw)
		}
		return string(raw)
	}
	if got := call("pause_dream"); !strings.Contains(got, "dreamHeld") || !state().Held {
		t.Fatalf("pause_dream answered %s", got)
	}
	if n := made.Load() - own; n != 0 || len(unfinishedCards(t, f)) != 0 {
		t.Fatalf("Dream made %d images and has %d cards while paused for everyone", n, len(unfinishedCards(t, f)))
	}
	events := apitest.Stream(t, f, "")
	call("resume_dream")
	waitDream(t, events, "dream.card", "ready")
	if got := state(); got.Held || got.Paused || got.Error == "Paused by an Administrator" {
		t.Fatalf("Dream resumed as %+v", got)
	}
}

// Only an administrator pauses Dream for everyone, and only where Dream is on.
func TestPausingDreamForEveryoneIsRefused(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	apitest.Request(t, f, "PUT", "/api/admin/queue/dream", `{"paused":true}`, nil, 404).Body.Close()
	f = dreamFixture(t, "", 4)
	apitest.Exec(t, f, "UPDATE accounts SET role='user'")
	apitest.Request(t, f, "PUT", "/api/admin/queue/dream", `{"paused":true}`, nil, 403).Body.Close()
}
