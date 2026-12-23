package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/maxexcloo/studio/internal/tools"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func libraryStudio(t *testing.T, url string) fixture {
	t.Helper()
	return pluginStudio(t, url, map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}, "library": {Enabled: true}})
}

// switchesOn runs every background task, as Studio does by default.
var switchesOn = config.Background{Captions: true, Titles: true, Embeddings: true, DreamReviews: true, DreamProposals: true}

func pluginStudio(t *testing.T, url string, registered map[string]plugin.Plugin, flags map[string]config.Plugin, options ...func(*plugin.Services)) fixture {
	t.Helper()
	return pluginStudioIn(t, t.TempDir(), url, registered, flags, options...)
}

// pluginStudioIn is pluginStudio keeping its data in dir, so a second Studio can start on it.
func pluginStudioIn(t *testing.T, dir, url string, registered map[string]plugin.Plugin, flags map[string]config.Plugin, options ...func(*plugin.Services)) fixture {
	t.Helper()
	// Library runs in every Studio, as main adds it.
	if _, ok := registered["library"]; !ok {
		registered["library"] = library.Plugin{}
	}
	flags["library"] = config.Plugin{Enabled: true}
	// Studio fills each plugin setting left unset with its default, as main does.
	for _, s := range config.Settings(plugin.SettingTypes(registered)) {
		id, key, _ := strings.Cut(strings.TrimPrefix(s.Key, "plugins."), ".")
		cfg, ok := flags[id]
		if !ok || s.Default == nil || key == "enabled" || strings.Contains(key, ".") {
			continue
		}
		if cfg.Settings == nil {
			cfg.Settings = map[string]any{}
		}
		if _, set := cfg.Settings[key]; !set {
			cfg.Settings[key] = s.Default
		}
		flags[id] = cfg
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	db, err := openDB(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	authn, err := auth.New(ctx, db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	client := radiance.New(url, "fake-secret")
	jobsProviders := queue.RadianceProviders(client, time.Second)
	jobsProviders["upscale"] = queue.NewUpscale(db, files, client, time.Second)
	jobs := queue.New(ctx, db, files, hub, jobsProviders)
	server := httptest.NewUnstartedServer(nil)
	origin := "http://" + server.Listener.Addr().String()
	services := plugin.Services{Store: db, Radiance: client, Background: radiance.NewBackground(client.FleetLoad, radiance.Window{}, 6000), Queue: jobs, Media: files, PublicURL: origin, Assistant: &radiance.Assistant{},
		Models: config.Models{Embedding: radiancefake.EmbedModel}, Switches: switchesOn}
	for _, option := range options {
		option(&services)
	}
	enabled, err := plugin.Load(ctx, registered, flags, services, hub, tools.Studio)
	if err != nil {
		t.Fatal(err)
	}
	if cloud := enabled["cloud"].Cloud; cloud != nil {
		services.Assistant.CloudChat, services.Assistant.CloudModels = cloud.Chat, cloud.Models
	}
	jobs.SetPrepare(enabled["library"].Prepare, enabled["chat"].Prepare)
	jobs.SetExpand(enabled["chat"].Expand, enabled["library"].Expand)
	plugin.AddProviders(jobsProviders, enabled)
	var tasks sync.WaitGroup
	for _, part := range enabled {
		for _, task := range part.Tasks {
			tasks.Go(func() { task(ctx) })
		}
	}
	stop := sync.OnceFunc(func() { cancel(); tasks.Wait(); jobs.Wait() })
	t.Cleanup(stop)
	server.Config.Handler = httpapi.API{DB: db, Auth: authn, Events: hub, Media: files, Queue: jobs, Radiance: client, Plugins: enabled, PublicURL: origin, Version: "fixture"}.Handler()
	server.Start()
	t.Cleanup(func() { server.CloseClientConnections(); server.Close() })
	f := fixture{url: server.URL, client: newClient(server), stop: stop, db: db, files: files, queue: jobs}
	request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	return f
}

type libraryItem struct {
	ID, Name string
	Version  int64
}

func TestLibraryVersionsInboxAndRadiance(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"qwen-image-2.1-iq8r","capabilities":{"image_generation":true},"metadata":{"lora_base_models":["Qwen"]}}]}`)
		case "GET /v1/loras":
			if r.URL.Query().Get("model") != "qwen-image-2.1-iq8r" {
				http.Error(w, "model missing", 400)
				return
			}
			io.WriteString(w, `{"data":[{"id":"fixture-adapter","metadata":{"base_model":"Qwen"}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/library"
	target := base + "/items/models/qwen-image-2.1-iq8r"
	if seeded := readJSON[libraryItem](t, request(t, f, "GET", target, "", nil, 200)); seeded.Version != 1 {
		t.Fatal("model record not seeded")
	}
	edit := `{"version":1,"name":"Updated Model","data":{"kind":"image","defaults":{"size":"512x512","num_inference_steps":18}}}`
	ev := stream(t, f, "")
	saved := readJSON[libraryItem](t, request(t, f, "PUT", target, edit, nil, 200))
	if saved.Version != 2 {
		t.Fatal("version did not increase")
	}
	eventOf(t, ev, "library.item.saved")
	request(t, f, "PUT", target, edit, nil, 409).Body.Close()
	request(t, f, "PUT", base+"/items/guides/scene", `{"name":"Forest Scene","data":{"instruction":"Describe the setting."}}`, nil, 201).Body.Close()
	list := readJSON[pages[libraryItem]](t, request(t, f, "GET", base+"/items/guides?q=Forest", "", nil, 200))
	if len(list.Items) != 1 || list.Items[0].ID != "scene" {
		t.Fatalf("guide search found %+v", list.Items)
	}
	request(t, f, "DELETE", base+"/items/guides/scene?version=1", "", nil, 204).Body.Close()
	request(t, f, "GET", base+"/loras?model=qwen-image-2.1-iq8r", "", nil, 200).Body.Close()
	request(t, f, "PUT", base+"/items/models/aaa-fixture", `{"name":"Restricted","uncensored":true,"data":{"kind":"image"}}`, nil, 201).Body.Close()
	request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	visible := readJSON[pages[libraryItem]](t, request(t, f, "GET", base+"/items/models?limit=1", "", nil, 200))
	if len(visible.Items) != 1 || visible.Items[0].ID != "qwen-image-2.1-iq8r" || visible.NextCursor != "" {
		t.Fatalf("model pagination exposed a restricted preset or cursor: %+v", visible)
	}

	// A model flagged in Library is hidden from an account without Uncensored Models, and shown
	// again once the flag is off.
	listed := func(path string) bool {
		response := request(t, f, "GET", path, "", nil, 200)
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		return strings.Contains(string(body), "qwen-image-2.1-iq8r")
	}
	flag := func(version int, on bool) {
		request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
		request(t, f, "PUT", target, fmt.Sprintf(`{"version":%d,"name":"Updated Model","uncensored":%t,"data":{"kind":"image"}}`, version, on), nil, 200).Body.Close()
		request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	}
	flag(2, true)
	if listed("/api/models") || listed(base+"/models") || listed(base+"/items/models") {
		t.Fatal("a flagged model was listed without Uncensored Models")
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"qwen-image-2.1-iq8r","request":{"prompt":"a tree"}}`, nil, 403).Body.Close()
	flag(3, false)
	if !listed("/api/models") || !listed(base+"/models") {
		t.Fatal("a model stayed hidden after its flag was turned off")
	}

	// A flagged LoRA is neither offered nor run without Uncensored Models, and its earlier versions hide with it.
	lora := base + "/items/loras/fixture-adapter"
	request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	request(t, f, "PUT", lora, `{"name":"Fixture","data":{}}`, nil, 201).Body.Close()
	request(t, f, "PUT", lora, `{"version":1,"name":"Fixture","uncensored":true,"data":{}}`, nil, 200).Body.Close()
	queued := `{"kind":"image","model":"qwen-image-2.1-iq8r","request":{"prompt":"a tree","loras":[{"name":"fixture-adapter","strength":0.8}]}}`
	offered := func() bool {
		response := request(t, f, "GET", base+"/loras?model=qwen-image-2.1-iq8r", "", nil, 200)
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		return strings.Contains(string(body), "fixture-adapter")
	}
	if !offered() {
		t.Fatal("a flagged LoRA was not offered with Uncensored Models")
	}
	request(t, f, "GET", base+"/versions/loras/fixture-adapter", "", nil, 200).Body.Close()
	request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	if offered() {
		t.Fatal("a flagged LoRA was offered without Uncensored Models")
	}
	request(t, f, "POST", "/api/jobs", queued, nil, 403).Body.Close()
	request(t, f, "GET", base+"/versions/loras/fixture-adapter", "", nil, 404).Body.Close()
}

func TestChatStreamsAndUsesStudioToolContract(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"chat-fixture","state":"resident","capabilities":{"chat":true,"tools":true}},{"id":"qwen-image-2.1-iq8r","capabilities":{"image_generation":true}},{"id":"krea-2-turbo-iq8r","capabilities":{"image_generation":true}}]}`)
		case "/v1/chat/completions":
			var body struct {
				Messages []radiance.ChatMessage
				Tools    []radiance.ChatTool
				Stream   bool
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Messages) < 2 || !body.Stream {
				http.Error(w, "invalid chat", 400)
				return
			}
			last := body.Messages[len(body.Messages)-1]
			writeChunk := func(s string) { fmt.Fprintf(w, "data: %s\n\n", s) }
			w.Header().Set("Content-Type", "text/event-stream")
			switch {
			case last.Role == "tool" && strings.Contains(last.Content, `"jobs":[{"id":`):
				writeChunk(`{"choices":[{"delta":{"content":"Queued the image."},"finish_reason":null}]}`)
				writeChunk(`{"choices":[{"delta":{},"finish_reason":"stop"}]}`)
			case strings.HasPrefix(last.Content, "User: hello\n"):
				writeChunk(`{"choices":[{"delta":{"content":"{\"title\": \"Friendly Greeting\"}"},"finish_reason":"stop"}]}`)
			case last.Content == "rewrite this":
				writeChunk(`{"choices":[{"delta":{"content":"A clear prompt."},"finish_reason":"stop"}]}`)
			case last.Content == "make an image":
				generation := false
				for _, tool := range body.Tools {
					if tool.Function.Name != "generate" {
						continue
					}
					// Chat's assistant may run a model the person names.
					if !strings.Contains(string(tool.Function.Parameters), `"models"`) {
						http.Error(w, "generate offered no model choice", 400)
						return
					}
					generation = true
				}
				if !generation {
					http.Error(w, "generation unavailable", 400)
					return
				}
				// Queue controls in the same reply do not stop the generation that follows them.
				for i := range 4 {
					writeChunk(fmt.Sprintf(`{"choices":[{"delta":{"tool_calls":[{"index":%d,"id":"control%d","type":"function","function":{"name":"control_queue","arguments":"{\"action\":\"clear_failed\"}"}}]}}]}`, i, i))
				}
				writeChunk(`{"choices":[{"delta":{"tool_calls":[{"index":4,"id":"call1","type":"function","function":{"name":"generate","arguments":"{\"kind\":\"image\",\"models\":[\"qwen-image-2.1-iq8r\"],"}}]}}]}`)
				writeChunk(`{"choices":[{"delta":{"tool_calls":[{"index":4,"function":{"arguments":"\"prompt\":\"A gum tree\"}"}}]},"finish_reason":"tool_calls"}]}`)
			default:
				reads := false
				for _, tool := range body.Tools {
					reads = reads || tool.Function.Name == "queue"
				}
				if !reads {
					http.Error(w, "read tools withheld", 400)
					return
				}
				writeChunk(`{"choices":[{"delta":{"content":"Ready."},"finish_reason":"stop"}]}`)
			}
			writeChunk("[DONE]")
		case "/v1/images/generations":
			var body struct {
				Size  string
				Steps int `json:"num_inference_steps"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Size != "1024x1024" || body.Steps != 28 {
				http.Error(w, "missing Library defaults", 400)
				return
			}
			fmt.Fprintf(w, "data: {\"type\":\"image_generation.completed\",\"b64_json\":%q,\"size\":\"1x1\",\"output_format\":\"png\"}\n\n", png)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/chat"
	type modelList struct{ Data []struct{ ID string } }
	models := readJSON[modelList](t, request(t, f, "GET", base+"/models", "", nil, 200))
	if len(models.Data) != 1 || models.Data[0].ID != "chat-fixture" {
		t.Fatalf("wrong chat models: %+v", models)
	}
	request(t, f, "PATCH", "/api/admin/accounts/1/work", `{"imageModel":"krea-2-turbo-iq8r","imageCount":4}`, nil, 200).Body.Close()
	conversation := readJSON[struct{ ID string }](t, request(t, f, "POST", base+"/conversations", `{"title":"Fixture","model":"chat-fixture"}`, nil, 201))
	path := base + "/conversations/" + conversation.ID
	ev := stream(t, f, "")
	request(t, f, "POST", path+"/messages", `{"content":"hello"}`, nil, 202).Body.Close()
	turn := eventOf(t, ev, "chat.turn")
	checkpoint := turn.id
	if !strings.Contains(string(turn.data), `"status":"idle"`) {
		t.Fatalf("turn failed: %s", turn.data)
	}
	// The model titles a new conversation after its first reply, once.
	until(t, ev, func(e event) bool {
		return e.kind == "chat.conversation.changed" && strings.Contains(string(e.data), `"title":"Friendly Greeting"`)
	})
	request(t, f, "POST", path+"/messages", `{"content":"make an image"}`, nil, 202).Body.Close()
	delta := eventOf(t, ev, "chat.delta")
	if !strings.Contains(string(delta.data), "Queued the image.") {
		t.Fatalf("unexpected chat delta: %s", delta.data)
	}
	turn = eventOf(t, ev, "chat.turn")
	if !strings.Contains(string(turn.data), `"status":"idle"`) {
		t.Fatalf("turn failed: %s", turn.data)
	}
	history := readJSON[struct{ Messages []radiance.ChatMessage }](t, request(t, f, "GET", path, "", nil, 200))
	if len(history.Messages) != 10 || history.Messages[8].Role != "tool" || history.Messages[8].ToolCallID != "call1" ||
		!strings.Contains(history.Messages[8].Content, `"jobs":[{"id":`) {
		t.Fatalf("unexpected history: %+v", history.Messages)
	}
	// Replay from before generation so a fast job completion is visible even if it arrived first.
	replay := stream(t, f, checkpoint)
	done := readJSONBytes[store.Job](t, eventOf(t, replay, "job.done").data)
	if done.Model != "qwen-image-2.1-iq8r" {
		t.Fatalf("the model the assistant named didn't run: %s", done.Model)
	}
	// A generation that names no count makes one image, not the account's Image Count.
	if n := string(requestOf(t, f, done.ID)["n"]); n != "1" {
		t.Fatalf("a chat generation with no count makes %s images", n)
	}
	if made, err := f.db.Media(t.Context(), 1, done.Results[0].ID); err != nil || made.Origin != "chat" || made.OriginRef != conversation.ID ||
		!strings.HasPrefix(setName(t, f, made.SetID), "chat:"+conversation.ID+":") {
		t.Fatalf("a chat's result should name its conversation and turn: %+v %v", made, err)
	}
	tools := readJSON[map[string]radiance.ToolDefinition](t, request(t, f, "GET", base+"/tools", "", nil, 200))
	for _, name := range []string{"generate", "search", "result", "gallery", "queue", "control_queue", "reuse", "library",
		"rewrite_prompt", "suggest_prompt", "animate", "edit_image", "more_like_this", "preferences"} {
		if tools[name].Name != name {
			t.Fatalf("missing %s in catalogue: %+v", name, tools)
		}
	}
	for _, name := range []string{"delete_media", "delete_preset", "edit_library", "upload"} {
		if tools[name].Name != "" {
			t.Fatalf("Chat offered the MCP-only tool %s", name)
		}
	}
}

func TestPromptAssistantKeepsToWhatTheModelTakes(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	const path = "/api/plugins/chat/assistant"
	type draft struct {
		Text    string
		LoRAs   []struct{ Name string }
		Patch   map[string]json.RawMessage
		Ignored []string
		Action  string
	}
	loras := readJSON[draft](t, request(t, f, "POST", path, `{"action":"loras","model":"fixture-chat","generationModel":"fixture-image",
		"prompt":"fixture:reply {\"loras\":[{\"name\":\"invented\"},{\"name\":\"fixture-adapter\",\"strength\":0.7,\"reason\":\"fits\"}]}"}`, nil, 200))
	if len(loras.LoRAs) != 1 || loras.LoRAs[0].Name != radiancefake.Adapter {
		t.Fatalf("suggested LoRAs outside the model's list: %+v", loras)
	}
	change := readJSON[draft](t, request(t, f, "POST", path, `{"action":"ask-change","model":"fixture-chat","generationModel":"fixture-video",
		"settings":{"prompt":"a gum tree","seconds":5},"change":"fixture:reply {\"action\":\"recreate\",\"seconds\":8,\"sampler\":\"res_multistep\",\"seed\":2.5,\"fps\":30}"}`, nil, 200))
	if patch, _ := json.Marshal(change.Patch); string(patch) != `{"sampler":"res_multistep"}` ||
		fmt.Sprint(change.Ignored) != "[fps seconds seed]" || change.Action != "recreate" {
		t.Fatalf("ask-change patch was not checked against the model: %+v", change)
	}
	// A video model can't be edited, and a chosen action must be one offered unless the mode fixes it.
	ask := func(mode, reply string, status int) draft {
		return readJSON[draft](t, request(t, f, "POST", path, fmt.Sprintf(`{"action":"ask-change","model":"fixture-chat","generationModel":"fixture-video",
			"prompt":"a gum tree","mode":%q,"change":%q}`, mode, "fixture:reply "+reply), nil, status))
	}
	ask("", `{"action":"edit","prompt":"a gum tree at dusk"}`, 502)
	ask("edit", `{"prompt":"a gum tree at dusk"}`, 400)
	if fixed := ask("animate", `{"action":"recreate","prompt":"the gum tree sways"}`, 200); fixed.Action != "animate" ||
		string(fixed.Patch["prompt"]) != `"the gum tree sways"` {
		t.Fatalf("a fixed mode was not the action: %+v", fixed)
	}
}

func TestPromptAssistantWaitsForAColdChatModel(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.Cold(200*time.Millisecond, 10*time.Millisecond))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	events := stream(t, f, "")
	draft := readJSON[struct{ Text string }](t, request(t, f, "POST", "/api/plugins/chat/assistant",
		`{"action":"rewrite","model":"fixture-chat","prompt":"fixture:reply A gum tree at dawn."}`, nil, 200))
	if draft.Text != "A gum tree at dawn." {
		t.Fatalf("assistant reply after the load: %+v", draft)
	}
	if loading := eventOf(t, events, "model.loading"); string(loading.data) != `{"model":"fixture-chat"}` {
		t.Fatalf("loading event: %s", loading.data)
	}
}
