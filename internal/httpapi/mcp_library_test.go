package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
)

// An administrator's MCP client patches a Library record and hears what changed, exports a
// collection through a link that needs no sign-in, and installs a file from a link.
func TestMCPLibraryPatchExportAndFiles(t *testing.T) {
	t.Parallel()
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "fixture LoRA weights") }))
	t.Cleanup(source.Close)
	ctx, cancel := context.WithCancel(context.Background())
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string]string{"loras": t.TempDir(), "models": t.TempDir()}, Sources: []agent.Source{{Origin: source.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	files := httptest.NewServer(sidecar.Handler())
	t.Cleanup(func() { cancel(); sidecar.Wait(); files.Close() })
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}},
		func(s *plugin.Services) { s.Agent = agent.NewClient(files.URL, "fixture-key") })
	apitest.Request(t, f, "PUT", "/api/library/items/guides/sdxl", `{"name":"Fixture","data":{"instruction":"Lead with the subject.","negative":"blurry"}}`, nil, 201).Body.Close()
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string, target any) {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if reply.IsError {
			t.Fatalf("%s failed: %+v", name, reply)
		}
		if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
			t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
		}
	}

	var patched struct {
		Record struct {
			Version int64
			Data    map[string]string
		}
		Diff []string
	}
	call("edit_library", `{"action":"patch","kind":"guides","id":"sdxl","version":1,"data":{"instruction":"Lead with the light.","negative":null}}`, &patched)
	want := []string{`- instruction: "Lead with the subject."`, `- negative: "blurry"`, `+ instruction: "Lead with the light."`}
	if patched.Record.Version != 2 || len(patched.Record.Data) != 1 || !slices.Equal(patched.Diff, want) {
		t.Fatalf("patched guide: %+v", patched)
	}

	var export struct{ Archive string }
	call("library", `{"action":"export","kind":"guides"}`, &export)
	response := apitest.Request(t, f.Guest(), "GET", strings.TrimPrefix(export.Archive, f.URL), "", nil, 200)
	exported, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if !strings.HasPrefix(export.Archive, f.URL+"/mcp/library?") || !strings.Contains(string(exported), "Lead with the light.") {
		t.Fatalf("export link %s gave %s", export.Archive, exported)
	}

	var started agent.Download
	call("library_files", fmt.Sprintf(`{"action":"download","url":%q,"directory":"loras"}`, source.URL+"/fixture.safetensors"), &started)
	if started.ID == "" || started.Name != "fixture.safetensors" {
		t.Fatalf("download: %+v", started)
	}
	var listing struct{ Downloads []agent.Download }
	call("library_files", `{"action":"list"}`, &listing)
	if len(listing.Downloads) != 1 || listing.Downloads[0].ID != started.ID {
		t.Fatalf("downloads: %+v", listing)
	}
	// Once the file is in, it is checked, renamed and removed as Library › Files does.
	deadline := time.Now().Add(10 * time.Second)
	for listing.Downloads[0].State != agent.Done {
		if time.Now().After(deadline) {
			t.Fatalf("the download did not finish: %+v", listing.Downloads[0])
		}
		time.Sleep(20 * time.Millisecond)
		call("library_files", `{"action":"list"}`, &listing)
	}
	var sum struct{ SHA256 string }
	call("library_files", `{"action":"checksum","directory":"loras","name":"fixture.safetensors"}`, &sum)
	if len(sum.SHA256) != 64 {
		t.Fatalf("checksum: %+v", sum)
	}
	var renamed struct{ Name string }
	call("library_files", `{"action":"rename","directory":"loras","name":"fixture.safetensors","new_name":"renamed.safetensors"}`, &renamed)
	if renamed.Name != "renamed.safetensors" {
		t.Fatalf("rename: %+v", renamed)
	}
	call("library_files", `{"action":"remove","directory":"loras","name":"renamed.safetensors"}`, &map[string]any{})
}
