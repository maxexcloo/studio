package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Grok is sent the resolution and shape asked for, and only shapes xAI lists.
func TestGrokIsSentTheResolutionAndShapeAskedFor(t *testing.T) {
	t.Parallel()
	type asked struct {
		Resolution string
		Aspect     string `json:"aspect_ratio"`
		Size       string
	}
	sent := make(chan asked, 1)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"grok-imagine-image-2.0"},{"id":"grok-imagine-video-1.5"},{"id":"gpt-image-1"}]}`)
		case "POST /v1/images/generations", "POST /v1/videos/generations":
			var body asked
			_ = json.NewDecoder(r.Body).Decode(&body)
			sent <- body
			if r.URL.Path == "/v1/images/generations" {
				fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, apitest.PNG)
				return
			}
			io.WriteString(w, `{"request_id":"fixture-video"}`)
		case "GET /v1/videos/fixture-video":
			fmt.Fprintf(w, `{"status":"done","video":{"url":%q}}`, "http://"+r.Host+"/assets/video")
		case "GET /assets/video":
			io.WriteString(w, "fixture video")
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	local := httptest.NewServer(radiancefake.New())
	defer local.Close()
	f := apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
		"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
	})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	ev := apitest.Stream(t, f, "")
	finished := func(name string, want asked) {
		t.Helper()
		if done := apitest.Until(t, ev, func(e apitest.Event) bool { return e.Kind == "job.done" || e.Kind == "job.failed" }); done.Kind == "job.failed" {
			t.Fatalf("%s failed: %s", name, done.Data)
		}
		if got := <-sent; got != want {
			t.Errorf("%s reached Grok as %+v, want %+v", name, got, want)
		}
	}
	for _, test := range []struct {
		arguments string
		want      asked
	}{
		{`"kind":"image","models":["grok-imagine-image-2.0"],"resolution":"2K","aspect":"16:9"`, asked{"2k", "16:9", ""}},
		{`"kind":"image","models":["grok-imagine-image-2.0"],"aspect":"4:5"`, asked{"", "3:4", ""}},
		{`"kind":"video","models":["grok-imagine-video-1.5"],"resolution":"1080p","aspect":"16:9"`, asked{"1080p", "16:9", ""}},
		// Any other model the gateway lists goes there too, not to Radiance.
		{`"kind":"image","models":["gpt-image-1"]`, asked{}},
	} {
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompt":"a gum tree","count":1,`+test.arguments+`}}}`,
			headers, 200)).Result
		if reply.IsError {
			t.Fatalf("generate with %s failed: %+v", test.arguments, reply)
		}
		finished(test.arguments, test.want)
	}
	// A size alone, rounded to 16 pixels, goes as the shape it stands for.
	for size, shape := range map[string]string{"1360x768": "16:9", "880x1168": "3:4"} {
		apitest.Request(t, f, "POST", "/api/jobs",
			`{"kind":"image","provider":"cloud","model":"grok-imagine-image-2.0","request":{"prompt":"A gum tree","size":"`+size+`"}}`, nil, 202).Body.Close()
		finished(size, asked{"", shape, ""})
	}
}
