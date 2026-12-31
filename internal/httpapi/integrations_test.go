package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	imagepng "image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestMCPDiscoveryAndRevocableResultLinks(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1",
		map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "chat": chat.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "chat": {Enabled: true}})
	item, err := f.Files.Ingest(t.Context(), "fixture", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Title: "Gum Tree"}, Body: io.NopCloser(strings.NewReader("fixture media"))})
	if err != nil {
		t.Fatal(err)
	}
	token := apitest.ReadJSON[struct{ ID, Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Test Agent"}`, nil, 201))
	if token.Token == "" {
		t.Fatal("token not issued")
	}
	apitest.Request(t, f, "POST", "/mcp", `{ }`, nil, 401).Body.Close()
	headers := map[string]string{
		"Authorization": "Bearer " + token.Token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
		"MCP-Protocol-Version": "2025-11-25",
	}
	initial := apitest.ReadJSON[struct {
		Result struct{ ProtocolVersion string }
	}](t, apitest.Request(t, f, "POST", "/mcp",
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"fixture","version":"1"}}}`, headers, 200))
	if initial.Result.ProtocolVersion != "2025-11-25" {
		t.Fatal("MCP did not negotiate the protocol")
	}
	apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, headers, 202).Body.Close()
	list := apitest.ReadJSON[struct {
		Result struct{ Tools []struct{ Name string } }
	}](t, apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, headers, 200))
	names := map[string]bool{}
	for _, tool := range list.Result.Tools {
		names[tool.Name] = true
	}
	chat := apitest.ReadJSON[map[string]radiance.ToolDefinition](t, apitest.Request(t, f, "GET", "/api/plugins/chat/tools", "", nil, 200))
	// MCP alone offers the upload tools and every destructive one.
	mcpOnly := []string{"delete_account", "delete_character", "delete_media", "delete_recipe", "delete_voice", "edit_library", "handover", "unfinished_items", "upload", "upload_link"}
	for _, name := range mcpOnly {
		if !names[name] || chat[name].Name != "" {
			t.Fatalf("%s should be offered to MCP only", name)
		}
	}
	if len(names) != len(chat)+len(mcpOnly) {
		t.Fatalf("tool catalogues differ: MCP %v, Chat %v", names, chat)
	}
	for name := range chat {
		if !names[name] {
			t.Fatalf("MCP tool %s missing", name)
		}
	}
	call := func(name string) string {
		t.Helper()
		data := fmt.Sprintf(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":%q,"arguments":{"action":"get","ids":[%d]}}}`, name, item.ID)
		res := apitest.ReadJSON[struct {
			Result struct {
				IsError bool
				Content []struct{ Text string }
			}
		}](t, apitest.Request(t, f, "POST", "/mcp", data, headers, 200))
		if res.Result.IsError || len(res.Result.Content) != 1 {
			t.Fatal("MCP tool invocation failed")
		}
		return res.Result.Content[0].Text
	}
	guest := f.Guest()
	var signed []struct{ File string }
	if err := json.Unmarshal([]byte(call("result")), &signed); err != nil || len(signed) != 1 || !strings.HasPrefix(signed[0].File, f.URL+"/mcp/media/") {
		t.Fatal("result get did not return a signed link")
	}
	apitest.Request(t, guest, "GET", strings.TrimPrefix(signed[0].File, f.URL), "", map[string]string{"Range": "bytes=0-2"}, 206).Body.Close()
	if link, _ := url.Parse(signed[0].File); link.Query().Has("expires") {
		t.Fatal("result link expires")
	}
	if again := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "GET", "/api/plugins/mcp/tokens/"+token.ID+"/secret", "", nil, 200)); again.Token != token.Token {
		t.Fatal("the token shown again isn't the one issued")
	}
	rotated := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens/"+token.ID+"/rotate", "", nil, 200))
	apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":5,"method":"tools/list"}`, headers, 401).Body.Close()
	headers["Authorization"] = "Bearer " + rotated.Token
	apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":5,"method":"tools/list"}`, headers, 200).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/plugins/mcp/tokens/"+token.ID, "", nil, 204).Body.Close()
	apitest.Request(t, guest, "GET", strings.TrimPrefix(signed[0].File, f.URL), "", nil, 404).Body.Close()
	apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":5,"method":"tools/list"}`, headers, 401).Body.Close()
}

func TestCloudGatewayJobs(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/assets/video" && r.Header.Get("Authorization") != "Bearer fixture" {
			http.Error(w, "missing gateway auth", 403)
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"grok-imagine-image"},{"id":"grok-imagine-video"},{"id":"not-media"}]}`)
		case "POST /v1/images/generations":
			var args struct{ Model, Prompt string }
			if json.NewDecoder(r.Body).Decode(&args) != nil || args.Model != "grok-imagine-image" || args.Prompt != "A gum tree" {
				http.Error(w, "bad image", 400)
				return
			}
			fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, apitest.PNG)
		case "POST /v1/videos/generations":
			io.WriteString(w, `{"request_id":"fixture-video"}`)
		case "GET /v1/videos/fixture-video":
			fmt.Fprintf(w, `{"status":"done","video":{"url":%q}}`, "http://"+r.Host+"/assets/video")
		case "GET /assets/video":
			if r.Header.Get("Authorization") != "" {
				http.Error(w, "leaked credential", 400)
				return
			}
			io.WriteString(w, "fixture video")
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
	})
	models := apitest.ReadJSON[struct{ Data []struct{ ID string } }](t, apitest.Request(t, f, "GET", "/api/plugins/cloud/models", "", nil, 200))
	if len(models.Data) != 2 {
		t.Fatal("gateway catalogue was not filtered")
	}
	ev := apitest.Stream(t, f, "")
	// A cloud model makes one image a request, so a count is that many jobs of one run.
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","provider":"cloud","model":"grok-imagine-image","request":{"prompt":"A gum tree","size":"512x512","count":2}}`, nil, 202).Body.Close()
	var done [2]jobs.Job
	for i := range done {
		if err := json.Unmarshal([]byte(apitest.EventOf(t, ev, "job.done").Data), &done[i]); err != nil {
			t.Fatal(err)
		}
	}
	if done[0].ID == done[1].ID || done[0].GroupID != done[1].GroupID {
		t.Fatalf("a count of two made jobs %d and %d in groups %d and %d", done[0].ID, done[1].ID, done[0].GroupID, done[1].GroupID)
	}
	for _, kind := range []string{"image", "video"} {
		body := fmt.Sprintf(`{"kind":"%s","provider":"cloud","model":"grok-imagine-%s","request":{"prompt":"A gum tree","size":"512x512"}}`, kind, kind)
		apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
		apitest.EventOf(t, ev, "job.done")
	}
	estimate := apitest.ReadJSON[struct{ Samples int }](t, apitest.Request(t, f, "POST", "/api/estimate",
		`{"kind":"image","provider":"cloud","model":"grok-imagine-image","request":{"prompt":"A gum tree"}}`, nil, 200))
	if estimate.Samples != 3 {
		t.Fatalf("unexpected cloud estimate: %+v", estimate)
	}
}

func TestCloudReferencesReachGrok(t *testing.T) {
	t.Parallel()
	sent := make(chan map[string]json.RawMessage, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"grok-imagine-image-2.0"},{"id":"grok-imagine-video-1.5"}]}`)
		case "POST /v1/images/edits", "POST /v1/videos/generations":
			var body map[string]json.RawMessage
			_ = json.NewDecoder(r.Body).Decode(&body)
			body["path"], _ = json.Marshal(r.URL.Path)
			sent <- body
			if strings.HasPrefix(r.URL.Path, "/v1/images") {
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
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
	})
	models := apitest.ReadJSON[struct {
		Data []struct {
			ID           string
			Capabilities struct {
				References      int
				EndFrame, Audio bool
			}
		}
	}](t, apitest.Request(t, f, "GET", "/api/plugins/cloud/models", "", nil, 200))
	if fmt.Sprint(models.Data) != "[{grok-imagine-image-2.0 {1 false false}} {grok-imagine-video-1.5 {1 true true}}]" {
		t.Fatalf("Grok's models did not say what they take: %+v", models.Data)
	}
	var pixel bytes.Buffer
	_ = imagepng.Encode(&pixel, image.NewRGBA(image.Rect(0, 0, 2, 2)))
	item, err := f.Files.Ingest(t.Context(), "grok-reference", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png"},
		Body: io.NopCloser(&pixel)})
	if err != nil {
		t.Fatal(err)
	}
	jpeg := func(raw json.RawMessage) bool {
		var p struct{ URL string }
		return json.Unmarshal(raw, &p) == nil && strings.HasPrefix(p.URL, "data:image/jpeg;base64,")
	}
	ev := apitest.Stream(t, f, "")
	for _, test := range []struct{ kind, model, references, settings, path string }{
		{"image", "grok-imagine-image-2.0", `{"id":%d}`, `"resolution":"2k"`, "/v1/images/edits"},
		{"video", "grok-imagine-video-1.5", `{"id":%d,"role":"start"},{"id":%[1]d,"role":"end"}`, `"resolution":"720p","sound":false`, "/v1/videos/generations"},
	} {
		body := fmt.Sprintf(`{"kind":%q,"provider":"cloud","model":%q,"request":{"prompt":"A gum tree",%s,"references":[%s]}}`,
			test.kind, test.model, test.settings, fmt.Sprintf(test.references, item.ID))
		apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
		if done := apitest.Until(t, ev, func(e apitest.Event) bool { return e.Kind == "job.done" || e.Kind == "job.failed" }); done.Kind == "job.failed" {
			t.Fatalf("%s job failed: %s", test.kind, done.Data)
		}
		got := <-sent
		if string(got["path"]) != strconv.Quote(test.path) || !jpeg(got["image"]) || (test.kind == "video") != jpeg(got["last_frame"]) {
			t.Fatalf("%s references reached Grok as %s with image %.40s and last frame %.40s", test.kind, got["path"], got["image"], got["last_frame"])
		}
		if sound := string(got["generate_audio"]); got["resolution"] == nil || (test.kind == "video") != (sound == "false") {
			t.Fatalf("%s settings reached Grok as resolution %s and generate_audio %s", test.kind, got["resolution"], sound)
		}
	}
	// A video that ends on a picture makes at most 720p.
	problem := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","provider":"cloud","model":"grok-imagine-video-1.5","request":{"prompt":"x","resolution":"1080p","references":[{"id":%d,"role":"start"},{"id":%[1]d,"role":"end"}]}}`, item.ID), nil, 400))
	if problem["field"] != "request.resolution" {
		t.Fatalf("1080p with an end frame was not refused on its field: %v", problem)
	}
	// Grok Image 2.0 edits one picture.
	problem = apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"image","provider":"cloud","model":"grok-imagine-image-2.0","request":{"prompt":"x","references":[{"id":%d},{"id":%[1]d}]}}`, item.ID), nil, 400))
	if problem["field"] != "request.references" {
		t.Fatalf("a second picture was not refused on its field: %v", problem)
	}
}

func TestChatModelsSayRadianceIsDown(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 424).Body.Close()
}

// While Radiance is out of reach the cloud's chat models are still listed, and nobody's chat starts on
// one they didn't choose. Any other failure of Radiance's stays one.
func TestCloudChatModelsAreListedWhileRadianceIsDown(t *testing.T) {
	t.Parallel()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"data":[{"id":"cloud/glm-flash","architecture":{"output_modalities":["text"]}}]}`)
	}))
	defer gateway.Close()
	const down, broken, up = 0, 1, 2
	var state atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		switch state.Load() {
		case down:
			// The connection drops with no answer, as one refused does.
			conn, _, err := http.NewResponseController(w).Hijack()
			if err == nil {
				conn.(*net.TCPConn).SetLinger(0)
				conn.Close()
			}
		case broken:
			http.Error(w, "broken", 500)
		default:
			io.WriteString(w, `{"data":[{"id":"chat-fixture","capabilities":{"chat":true}}]}`)
		}
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	})
	listed := func() string {
		t.Helper()
		answer := apitest.ReadJSON[struct {
			Data        []struct{ ID string }
			Default     string
			Unavailable bool
		}](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
		return fmt.Sprintf("%+v", answer)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"textModel":"chat-fixture"}`, nil, 200).Body.Close()
	if got := listed(); got != "{Data:[{ID:cloud/glm-flash}] Default: Unavailable:true}" {
		t.Fatalf("with Radiance down the models were %s", got)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"textModel":"cloud/glm-flash"}`, nil, 200).Body.Close()
	if got := listed(); got != "{Data:[{ID:cloud/glm-flash}] Default:cloud/glm-flash Unavailable:true}" {
		t.Fatalf("with Radiance down and a cloud model chosen the models were %s", got)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"textModel":"chat-fixture"}`, nil, 200).Body.Close()
	state.Store(broken)
	apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 502).Body.Close()
	state.Store(up)
	if got := listed(); got != "{Data:[{ID:chat-fixture} {ID:cloud/glm-flash}] Default:chat-fixture Unavailable:false}" {
		t.Fatalf("with Radiance back the models were %s", got)
	}
}

// Upscaling while Radiance is down says so without its address or what the connection reported.
func TestUpscalingSaysOnlyThatItIsUnavailable(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	item, err := f.Files.Ingest(t.Context(), "upscale-source", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png"},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))})
	if err != nil {
		t.Fatal(err)
	}
	for _, answer := range []*http.Response{
		apitest.Request(t, f, "GET", "/api/upscale", "", nil, 503),
		apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":"up","request":{},"parentId":%d}`, item.ID), nil, 503),
	} {
		if said := apitest.ReadJSON[map[string]string](t, answer)["error"]; said != "Upscaling is unavailable" {
			t.Errorf("a person was told %q", said)
		}
	}
}

func TestChatOnCloudModels(t *testing.T) {
	t.Parallel()
	var asked, sawImage, effort atomic.Value
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"cloud/glm-flash","context_length":131072,"supported_parameters":["tools","reasoning"],"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},{"id":"cloud/kimi-uncensored","architecture":{"output_modalities":["text"]}},
				{"id":"deepseek/deepseek-chat","architecture":{"output_modalities":["text"]}},
				{"id":"local/fixture","architecture":{"output_modalities":["text"]}},
				{"id":"openai/text-embedding-3-small"},{"id":"openrouter/maker/painter","architecture":{"output_modalities":["image","text"]}}]}`)
		case "POST /v1/chat/completions":
			var body struct {
				Model    string
				Stream   bool
				Messages json.RawMessage
				Effort   string `json:"reasoning_effort"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || !body.Stream {
				http.Error(w, "invalid chat", 400)
				return
			}
			asked.Store(body.Model)
			// A chat's title is asked for on its own and may arrive after a later turn starts.
			if strings.Contains(string(body.Messages), "briefly") {
				effort.Store(body.Effort)
			}
			sawImage.Store(strings.Contains(string(body.Messages), `"image_url"`))
			io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hello.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.Error(w, "Radiance asked to chat", 400)
			return
		}
		io.WriteString(w, `{"data":[{"id":"chat-fixture","capabilities":{"chat":true}}]}`)
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	})
	// Chat lists only the gateway's cloud/ aliases, not the provider models behind them.
	type modelList struct {
		Data []struct {
			ID, Name string
			Context  int `json:"max_model_len"`
		}
	}
	models := apitest.ReadJSON[modelList](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
	if fmt.Sprint(models.Data) != "[{chat-fixture Chat Fixture 0} {cloud/glm-flash GLM Flash 131072} {cloud/kimi-uncensored Kimi Uncensored 0}]" {
		t.Fatalf("wrong chat models: %+v", models.Data)
	}
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	models = apitest.ReadJSON[modelList](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
	if len(models.Data) != 2 {
		t.Fatalf("uncensored cloud model listed without access: %+v", models.Data)
	}
	apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"title":"Fixture","model":"cloud/kimi-uncensored"}`, nil, 400).Body.Close()
	conversation := apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"title":"Fixture","model":"cloud/glm-flash"}`, nil, 201))
	ev := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/plugins/chat/conversations/"+conversation.ID+"/messages", `{"content":"hello"}`, nil, 202).Body.Close()
	if turn := apitest.EventOf(t, ev, "chat.turn"); !strings.Contains(string(turn.Data), `"status":"idle"`) || asked.Load() != "cloud/glm-flash" {
		t.Fatalf("cloud turn did not reach the gateway: %s", turn.Data)
	}

	// A cloud model the gateway lists as taking image input reads the images a message attaches.
	vision := apitest.ReadJSON[struct {
		Data []struct {
			ID           string
			Capabilities struct{ Image bool }
		}
	}](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
	if len(vision.Data) != 2 || !vision.Data[1].Capabilities.Image {
		t.Fatalf("vision model not marked as reading images: %+v", vision.Data)
	}
	item := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "A fox", Params: "{}", Width: 64, Height: 64, Created: time.Now().UnixMilli()}})[0]
	apitest.Request(t, f, "POST", "/api/plugins/chat/conversations/"+conversation.ID+"/messages", fmt.Sprintf(`{"content":"what is this?","images":[%d]}`, item), nil, 202).Body.Close()
	if turn := apitest.EventOf(t, ev, "chat.turn"); !strings.Contains(string(turn.Data), `"status":"idle"`) || sawImage.Load() != true {
		t.Fatalf("image did not reach the cloud vision model: %s", turn.Data)
	}

	// A reasoning model thinks as hard as the chat says; Off asks it not to.
	apitest.Request(t, f, "PUT", "/api/plugins/chat/conversations/"+conversation.ID, `{"title":"Fixture","model":"cloud/glm-flash","thinking":"off"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", "/api/plugins/chat/conversations/"+conversation.ID, `{"title":"Fixture","model":"cloud/glm-flash","thinking":"most"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/plugins/chat/conversations/"+conversation.ID+"/messages", `{"content":"briefly"}`, nil, 202).Body.Close()
	if turn := apitest.EventOf(t, ev, "chat.turn"); !strings.Contains(string(turn.Data), `"status":"idle"`) || effort.Load() != "none" {
		t.Fatalf("thinking off reached the gateway as %q: %s", effort.Load(), turn.Data)
	}
}

func TestCivitaiReferenceAndRedditGalleryImport(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/civitai/") && r.Header.Get("Authorization") != "Bearer fixture-civitai" {
			http.Error(w, "auth required", 403)
			return
		}
		switch r.URL.Path {
		case "/civitai/models":
			if r.URL.Query().Get("types") != "LORA" {
				http.Error(w, "missing adapter type", 400)
				return
			}
			io.WriteString(w, `{"items":[{"id":42,"name":"Fixture LoRA","type":"LORA","modelVersions":[{"id":11,"baseModel":"SDXL","files":[{"name":"fixture_lora.safetensors","type":"Model"}]}]}]}`)
		case "/civitai/models/42":
			io.WriteString(w, `{"id":42,"name":"Fixture LoRA","type":"LORA","modelVersions":[{"id":11,"baseModel":"SDXL","files":[{"name":"fixture_lora.safetensors","type":"Model"}]}]}`)
		case "/civitai/images":
			io.WriteString(w, `{"items":[{"id":7,"url":"https://fixtures.invalid/a.png","nsfwLevel":1,"meta":{"prompt":"fixture"}}]}`)
		case "/r/AustralianPlants/comments/po12.rss":
			io.WriteString(w, `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item><title>Gum Tree</title>`+
				`<link>https://redlib.example/r/AustralianPlants/comments/po12/gum/</link><author>fixture</author>`+
				`<content:encoded><![CDATA[<a href="https://redlib.example/img/image.png"><img src="https://redlib.example/img/image.png"/></a>]]></content:encoded></item></channel></rss>`)
		case "/img/image.png":
			data := strings.NewReader(apitest.PNG)
			io.Copy(w, base64.NewDecoder(base64.StdEncoding, data))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "reddit": reddit.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL + "/civitai", "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"reddit": {Enabled: true, Settings: map[string]any{"redlib-url": upstream.URL}}})
	apitest.Request(t, f, "GET", "/api/plugins/civitai/models?kind=lora", "", nil, 200).Body.Close()
	apitest.Request(t, f, "GET", "/api/plugins/civitai/models/42", "", nil, 200).Body.Close()
	apitest.Request(t, f, "GET", "/api/plugins/civitai/media?modelId=42", "", nil, 200).Body.Close()
	ev := apitest.Stream(t, f, "")
	const gum = `{"index":0,"subreddit":"AustralianPlants"}`
	apitest.Request(t, f, "POST", "/api/plugins/reddit/posts/po12/import", `{"index":0,"subreddit":"../x"}`, nil, 400).Body.Close()
	first := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", "/api/plugins/reddit/posts/po12/import", gum, nil, 201))
	apitest.EventOf(t, ev, "media.created")
	second := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", "/api/plugins/reddit/posts/po12/import", gum, nil, 201))
	if first.ID == 0 || first.ID != second.ID || second.Title != "Gum Tree" {
		t.Fatalf("Reddit retry duplicated media: %+v %+v", first, second)
	}
}

func TestCivitaiUpdateCheckMarksOutdatedLoras(t *testing.T) {
	t.Parallel()
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		version := func(id int, base string) string {
			return fmt.Sprintf(`{"id":%d,"name":"v%d","baseModel":"%s","files":[{"name":"fixture_v%d.safetensors","type":"Model"}]}`, id, id, base, id)
		}
		switch r.URL.Path {
		case "/models/42":
			fmt.Fprintf(w, `{"id":42,"name":"Fixture LoRA","type":"LORA","modelVersions":[%s,%s,%s]}`,
				version(13, "Flux.1 D"), version(12, "SDXL 1.0"), version(11, "SDXL 1.0"))
		case "/model-versions/11":
			fmt.Fprintf(w, `{"modelId":42,"model":{"name":"Fixture LoRA","type":"LORA","nsfw":false},%s`, version(11, "SDXL 1.0")[1:])
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}}})
	if err := records.Import(t.Context(), f.DB, []records.Entry{{Kind: "loras", ID: "fixture_v11", Name: "Fixture LoRA",
		Data: json.RawMessage(`{"modelId":42,"versionId":11}`)}}); err != nil {
		t.Fatal(err)
	}
	ev := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/plugins/civitai/updates/check", "", nil, 202).Body.Close()
	apitest.EventOf(t, ev, "civitai.updates.checked")
	checked := calls.Load()

	list := apitest.ReadJSON[struct{ Items []records.Entry }](t, apitest.Request(t, f, "GET", "/api/library/items/loras", "", nil, 200))
	if len(list.Items) != 1 || list.Items[0].ID != "fixture_v11" || !list.Items[0].Outdated || list.Items[0].Latest.VersionID != 12 {
		t.Fatalf("LoRA not marked outdated by the SDXL update: %+v", list.Items)
	}
	if calls.Load() != checked {
		t.Fatal("listing LoRAs called Civitai")
	}
}

func TestCloudTextCreditsReadOnDemandAndCache(t *testing.T) {
	t.Parallel()
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Studio lists the gateway's models at start, which asks nothing of the balance.
		if r.URL.Path == "/v1/models" {
			http.NotFound(w, r)
			return
		}
		calls.Add(1)
		if r.URL.Path != "/user/balance" || r.Header.Get("Authorization") != "Bearer fixture-credit" {
			http.Error(w, "unexpected credit request", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"is_available":true,"balance_infos":[{"currency":"USD","total_balance":"2.50","topped_up_balance":"2.00"}]}`)
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"cloud": cloud.Plugin{}},
		map[string]config.Plugin{"cloud": {Enabled: true, Settings: map[string]any{
			"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD_KEY",
			"text-credits": []map[string]string{{"kind": "deepseek", "url": upstream.URL + "/user/balance", "api-key-env": "STUDIO_TEST_CREDITS_KEY"}},
			"dashboards":   []map[string]string{{"label": "Gateway", "url": "https://gateway.example.org/usage"}},
		}}})
	if calls.Load() != 0 {
		t.Fatal("credit balance was requested before an administrator asked for it")
	}
	type credit struct {
		Provider, Label string
		Amounts         []struct {
			Currency  string
			Available float64
		}
	}
	for range 2 {
		reply := apitest.ReadJSON[struct {
			Providers  []credit
			Dashboards []struct{ Label, URL string }
		}](t, apitest.Request(t, f, "GET", "/api/plugins/cloud/text-credits", "", nil, 200))
		result := reply.Providers
		if len(result) != 1 || result[0].Provider != "deepseek" || result[0].Label != "DeepSeek" || len(result[0].Amounts) != 1 ||
			result[0].Amounts[0].Currency != "USD" || result[0].Amounts[0].Available != 2.50 ||
			len(reply.Dashboards) != 1 || reply.Dashboards[0].Label != "Gateway" {
			t.Fatalf("wrong administrator balance: %+v", reply)
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("cache made %d upstream calls", calls.Load())
	}
}

// A chat pool's members take the pool's name, so a chat on one still reads as the pool, and the
// picker leaves them out; local models list by their cards' display names, as /api/models names
// them, or their IDs read as words.
func TestChatPoolMembersReadAsThePool(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"data":[{"id":"writer-fast","capabilities":{"chat":true}},
			{"id":"writer","virtual":true,"pool":["writer-fast"],"capabilities":{"chat":true},"metadata":{"display_name":"Qwen9 Writer"}},
			{"id":"alpha","capabilities":{"chat":true}}]}`)
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	models := apitest.ReadJSON[struct {
		Data []struct {
			ID, Name string
			Member   bool
		}
	}](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
	if fmt.Sprint(models.Data) != "[{alpha Alpha false} {writer-fast Qwen9 Writer true} {writer Qwen9 Writer false}]" {
		t.Fatalf("wrong chat models: %+v", models.Data)
	}
}
