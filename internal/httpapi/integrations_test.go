package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestMCPDiscoveryAndRevocableResultLinks(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_SIGNING", strings.Repeat("test", 8))
	f := pluginStudio(t, "http://127.0.0.1:1",
		map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "chat": chat.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "chat": {Enabled: true}, "library": {Enabled: true}})
	item, err := f.files.Ingest(t.Context(), "fixture", media.Input{Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Title: "Gum Tree", Params: json.RawMessage("{}")}, Body: io.NopCloser(strings.NewReader("fixture media"))})
	if err != nil {
		t.Fatal(err)
	}
	token := readJSON[struct{ ID, Token string }](t, request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Test Agent"}`, nil, 201))
	if token.Token == "" {
		t.Fatal("token not issued")
	}
	request(t, f, "POST", "/mcp", `{ }`, nil, 401).Body.Close()
	headers := map[string]string{
		"Authorization": "Bearer " + token.Token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
		"MCP-Protocol-Version": "2025-11-25",
	}
	initial := readJSON[struct {
		Result struct{ ProtocolVersion string }
	}](t, request(t, f, "POST", "/mcp",
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"fixture","version":"1"}}}`, headers, 200))
	if initial.Result.ProtocolVersion != "2025-11-25" {
		t.Fatal("MCP did not negotiate the protocol")
	}
	request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, headers, 202).Body.Close()
	list := readJSON[struct {
		Result struct{ Tools []struct{ Name string } }
	}](t, request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, headers, 200))
	names := map[string]bool{}
	for _, tool := range list.Result.Tools {
		names[tool.Name] = true
	}
	chat := readJSON[map[string]radiance.ToolDefinition](t, request(t, f, "GET", "/api/plugins/chat/tools", "", nil, 200))
	// MCP alone offers the upload and review tools and every destructive one.
	mcpOnly := []string{"clear_failed_items", "delete_card", "delete_preset", "handover", "library_edit", "review", "trash", "upload", "upload_link"}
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
		res := readJSON[struct {
			Result struct {
				IsError bool
				Content []struct{ Text string }
			}
		}](t, request(t, f, "POST", "/mcp", data, headers, 200))
		if res.Result.IsError || len(res.Result.Content) != 1 {
			t.Fatal("MCP tool invocation failed")
		}
		return res.Result.Content[0].Text
	}
	guest := fixture{url: f.url, client: &http.Client{Timeout: f.client.Timeout}}
	var signed []struct{ File string }
	if err := json.Unmarshal([]byte(call("result")), &signed); err != nil || len(signed) != 1 || !strings.HasPrefix(signed[0].File, f.url+"/mcp/media/") {
		t.Fatal("result get did not return a signed link")
	}
	request(t, guest, "GET", strings.TrimPrefix(signed[0].File, f.url), "", map[string]string{"Range": "bytes=0-2"}, 206).Body.Close()
	request(t, f, "DELETE", "/api/plugins/mcp/tokens/"+token.ID, "", nil, 204).Body.Close()
	request(t, guest, "GET", strings.TrimPrefix(signed[0].File, f.url), "", nil, 404).Body.Close()
	request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":5,"method":"tools/list"}`, headers, 401).Body.Close()
}

func TestCloudQuotaAndGatewayJobs(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_CLOUD", "fixture")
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
			fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, png)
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 2}},
	})
	models := readJSON[struct{ Data []struct{ ID string } }](t, request(t, f, "GET", "/api/plugins/cloud/models", "", nil, 200))
	if len(models.Data) != 2 {
		t.Fatal("gateway catalogue was not filtered")
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"cloud.image","model":"grok-imagine-image","request":{"prompt":"fixture","n":2}}`, nil, 400).Body.Close()
	ev := stream(t, f, "")
	for _, kind := range []string{"image", "video"} {
		body := fmt.Sprintf(`{"kind":"cloud.%s","model":"grok-imagine-%s","request":{"prompt":"A gum tree","size":"512x512"}}`, kind, kind)
		request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
		eventOf(t, ev, "job.done")
	}
	usage := readJSON[struct{ Used, Limit int }](t, request(t, f, "GET", "/api/plugins/cloud/usage", "", nil, 200))
	if usage.Used != 2 || usage.Limit != 2 {
		t.Fatalf("unexpected cloud usage: %+v", usage)
	}
	estimate := readJSON[struct{ Samples, Credits int }](t, request(t, f, "POST", "/api/estimate",
		`{"kind":"cloud.image","model":"grok-imagine-image","request":{"prompt":"A gum tree"}}`, nil, 200))
	if estimate.Samples != 1 || estimate.Credits != 1 {
		t.Fatalf("unexpected cloud estimate: %+v", estimate)
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"cloud.image","model":"grok-imagine-image","request":{"prompt":"A gum tree"}}`, nil, 429).Body.Close()
}

func TestChatOnCloudModels(t *testing.T) {
	t.Setenv("STUDIO_TEST_CLOUD", "fixture")
	var asked atomic.Value
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"cloud/glm-flash"},{"id":"cloud/kimi-uncensored"},{"id":"deepseek/deepseek-chat"}]}`)
		case "POST /v1/chat/completions":
			var body struct {
				Model  string
				Stream bool
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || !body.Stream {
				http.Error(w, "invalid chat", 400)
				return
			}
			asked.Store(body.Model)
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
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD", "daily-limit": 1,
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	})
	type modelList struct{ Data []struct{ ID, Name string } }
	models := readJSON[modelList](t, request(t, f, "GET", "/api/plugins/chat/models", "", nil, 200))
	if fmt.Sprint(models.Data) != "[{chat-fixture } {cloud/glm-flash GLM Flash (Cloud)} {cloud/kimi-uncensored Kimi Uncensored (Cloud)}]" {
		t.Fatalf("wrong chat models: %+v", models.Data)
	}
	request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	models = readJSON[modelList](t, request(t, f, "GET", "/api/plugins/chat/models", "", nil, 200))
	if len(models.Data) != 2 {
		t.Fatalf("uncensored cloud model listed without access: %+v", models.Data)
	}
	request(t, f, "POST", "/api/plugins/chat/conversations", `{"title":"Fixture","model":"cloud/kimi-uncensored"}`, nil, 400).Body.Close()
	conversation := readJSON[struct{ ID string }](t, request(t, f, "POST", "/api/plugins/chat/conversations", `{"title":"Fixture","model":"cloud/glm-flash"}`, nil, 201))
	ev := stream(t, f, "")
	request(t, f, "POST", "/api/plugins/chat/conversations/"+conversation.ID+"/messages", `{"content":"hello"}`, nil, 202).Body.Close()
	if turn := eventOf(t, ev, "chat.turn"); !strings.Contains(string(turn.data), `"status":"idle"`) || asked.Load() != "cloud/glm-flash" {
		t.Fatalf("cloud turn did not reach the gateway: %s", turn.data)
	}
}

func TestCivitaiReferenceAndRedditGalleryImport(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture-civitai")
	post := `{"data":{"children":[{"data":{"id":"po12","title":"Gum Tree","author":"fixture","subreddit":"AustralianPlants","gallery_data":{"items":[{"media_id":"one"},{"media_id":"two"}]},"media_metadata":{"one":{"status":"valid","s":{"u":"ORIGIN/image.png","x":1,"y":1}},"two":{"status":"valid","s":{"u":"ORIGIN/second.png","x":2,"y":2}}},"secure_media":{"reddit_video":{"fallback_url":"ORIGIN/clip.mp4","width":400,"height":200}}}}],"after":"t3_next"}}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := "http://" + r.Host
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
		case "/r/AustralianPlants/new.json", "/user/fixture/submitted.json":
			io.WriteString(w, strings.ReplaceAll(post, "ORIGIN", origin))
		case "/comments/po12.json":
			io.WriteString(w, "["+strings.ReplaceAll(post, "ORIGIN", origin)+"]")
		case "/image.png":
			data := strings.NewReader(png)
			io.Copy(w, base64.NewDecoder(base64.StdEncoding, data))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "reddit": reddit.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL + "/civitai", "api-token-env": "STUDIO_TEST_CIVITAI"}},
			"reddit": {Enabled: true, Settings: map[string]any{"url": upstream.URL}}, "library": {Enabled: true}})
	request(t, f, "GET", "/api/plugins/civitai/models?kind=lora", "", nil, 200).Body.Close()
	request(t, f, "GET", "/api/plugins/civitai/models/42", "", nil, 200).Body.Close()
	request(t, f, "GET", "/api/plugins/civitai/media?modelId=42", "", nil, 200).Body.Close()
	request(t, f, "POST", "/api/plugins/civitai/models/42/import", "", nil, 201).Body.Close()
	libraryItem := readJSON[struct{ Name string }](t, request(t, f, "GET", "/api/plugins/library/items/loras/fixture_lora", "", nil, 200))
	if libraryItem.Name != "Fixture LoRA" {
		t.Fatal("reference not imported")
	}
	for _, feed := range []string{"subreddits/AustralianPlants", "users/fixture"} {
		posts := readJSON[struct {
			Items []struct{ Media []struct{ Kind string } }
			After string
		}](t, request(t, f, "GET", "/api/plugins/reddit/"+feed, "", nil, 200))
		if len(posts.Items) != 1 || len(posts.Items[0].Media) != 3 || posts.Items[0].Media[2].Kind != "video" || posts.After != "t3_next" {
			t.Fatal("unexpected normalised post")
		}
	}
	ev := stream(t, f, "")
	first := readJSON[store.Media](t, request(t, f, "POST", "/api/plugins/reddit/posts/po12/import", `{"index":0}`, nil, 201))
	eventOf(t, ev, "media.created")
	second := readJSON[store.Media](t, request(t, f, "POST", "/api/plugins/reddit/posts/po12/import", `{"index":0}`, nil, 201))
	if first.ID == 0 || first.ID != second.ID || second.Title != "Gum Tree" {
		t.Fatalf("Reddit retry duplicated media: %+v %+v", first, second)
	}
}

func TestCivitaiUpdateCheckMarksOutdatedLoras(t *testing.T) {
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture-civitai")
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
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"library": {Enabled: true},
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-token-env": "STUDIO_TEST_CIVITAI"}}})
	request(t, f, "POST", "/api/plugins/civitai/model-versions/11/import", "", nil, 201).Body.Close()
	ev := stream(t, f, "")
	request(t, f, "POST", "/api/plugins/civitai/updates/check", "", nil, 202).Body.Close()
	eventOf(t, ev, "civitai.updates.checked")
	checked := calls.Load()

	list := readJSON[struct{ Items []library.Entry }](t, request(t, f, "GET", "/api/plugins/library/items/loras", "", nil, 200))
	if len(list.Items) != 1 || list.Items[0].ID != "fixture_v11" || !list.Items[0].Outdated || list.Items[0].Latest.VersionID != 12 {
		t.Fatalf("LoRA not marked outdated by the SDXL update: %+v", list.Items)
	}
	if calls.Load() != checked {
		t.Fatal("listing LoRAs called Civitai")
	}
}

func TestCloudTextCreditsReadOnDemandAndCache(t *testing.T) {
	t.Setenv("STUDIO_TEST_CLOUD_KEY", "fixture-gateway")
	t.Setenv("STUDIO_TEST_CREDITS_KEY", "fixture-credit")
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/user/balance" || r.Header.Get("Authorization") != "Bearer fixture-credit" {
			http.Error(w, "unexpected credit request", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"is_available":true,"balance_infos":[{"currency":"USD","total_balance":"2.50","topped_up_balance":"2.00"}]}`)
	}))
	defer upstream.Close()
	f := pluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"cloud": cloud.Plugin{}},
		map[string]config.Plugin{"cloud": {Enabled: true, Settings: map[string]any{
			"url": upstream.URL, "api-key-env": "STUDIO_TEST_CLOUD_KEY", "daily-limit": 5,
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
		reply := readJSON[struct {
			Providers  []credit
			Dashboards []struct{ Label, URL string }
		}](t, request(t, f, "GET", "/api/plugins/cloud/text-credits", "", nil, 200))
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
