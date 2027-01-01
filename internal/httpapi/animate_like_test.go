package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Every way a person animates a picture likes it once, whatever it was rated, telling open pages and
// Taste. Extending a clip and Dream's own animations like nothing.
func TestAnimatingAPictureLikesIt(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}, "mcp": mcp.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: true},
			"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).Token
	account, err := f.DB.Accounts.EnabledAccount(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	verdict := func(id int64) string {
		t.Helper()
		item, err := f.DB.Items.Media(t.Context(), 1, id)
		if err != nil {
			t.Fatal(err)
		}
		return item.Verdict
	}
	samples := func() int {
		t.Helper()
		return apitest.ReadJSON[struct{ Learnt struct{ Samples int } }](t,
			apitest.Request(t, f, "GET", "/api/plugins/taste/profile", "", nil, 200)).Learnt.Samples
	}
	ways := []struct {
		name    string
		animate func(id int64)
	}{
		{"the assistant", func(id int64) {
			apitest.Request(t, f, "POST", "/api/assistant/animate", fmt.Sprintf(`{"ids":[%d],"model":"fixture-chat","generationModel":%q,"prompt":"the branches sway"}`,
				id, radiancefake.VideoModel), nil, 202).Body.Close()
		}},
		{"a job", func(id int64) {
			apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"parentId":%d,"action":"animate","request":{"prompt":"wind","references":[{"id":%d,"role":"start"}]}}`,
				radiancefake.VideoModel, id, id), nil, 202).Body.Close()
		}},
		{"Composer's start frame", func(id int64) {
			apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"wind","references":[{"id":%d,"role":"start"}]}}`,
				radiancefake.VideoModel, id), nil, 202).Body.Close()
		}},
		{"Chat and MCP's generate", func(id int64) {
			reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
				fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"kind":"video","prompt":"wind","count":1,"models":[%q],"references":[%d]}}}`,
					radiancefake.VideoModel, id),
				map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}, 200)).Result
			if reply.IsError {
				t.Fatalf("generate: %+v", reply)
			}
		}},
	}
	for _, way := range ways {
		for _, was := range []string{"neutral", "hide", "star"} {
			item := generated(t, f, way.name+" "+was)
			if was != "neutral" {
				rate(t, f, item.ID, was)
			}
			before, events := samples(), apitest.Stream(t, f, "")
			way.animate(item.ID)
			if got := verdict(item.ID); got != "star" {
				t.Fatalf("%s left a %s picture %q", way.name, was, got)
			}
			if was != "star" {
				var told items.Media
				if err := json.Unmarshal(apitest.EventOf(t, events, "media.verdict").Data, &told); err != nil || told.ID != item.ID || told.Verdict != "star" {
					t.Fatalf("%s told pages %+v: %v", way.name, told, err)
				}
			}
			want := before
			if was == "neutral" {
				want++
			}
			if got := samples(); got != want {
				t.Fatalf("%s of a %s picture took Taste from %d samples to %d, want %d", way.name, was, before, got, want)
			}
		}
	}

	clip := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "video", Prompt: "a creek", Params: "{}", Width: 64, Height: 64, Created: 1000}})[0]
	extended := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"parentId":%d,"action":"animate","request":{"prompt":"it runs on","references":[{"id":%d,"role":"start"}]}}`,
		radiancefake.VideoModel, clip, clip), nil, 202))
	if got := verdict(clip); got != "neutral" {
		t.Fatalf("extending a clip rated it %q", got)
	}
	if frame := apitest.ReferencesOf(t, f, extended.ID)[0].ID; frame == clip || verdict(frame) != "neutral" {
		t.Fatalf("extending a clip rated its hidden last frame %q", verdict(frame))
	}

	item := generated(t, f, "a dreamt gum tree")
	if err := f.Queue.AdmitBatch(t.Context(), account, []jobs.Job{{Kind: "video", Model: radiancefake.VideoModel, Request: []byte(`{"prompt":"wind"}`),
		ParentID: &item.ID, Action: "animate", Origin: "dream", References: []provenance.Reference{{ID: item.ID, Role: "start"}}}}, nil); err != nil {
		t.Fatal(err)
	}
	if got := verdict(item.ID); got != "neutral" {
		t.Fatalf("Dream's own animation rated its picture %q", got)
	}
}

func rate(t *testing.T, f apitest.Fixture, id int64, verdict string) {
	t.Helper()
	apitest.Request(t, f, "PUT", fmt.Sprintf("/api/media/%d/verdict", id), fmt.Sprintf(`{"verdict":%q}`, verdict), nil, 200).Body.Close()
}
