package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/library"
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

func pluginStudio(t *testing.T, url string, registered map[string]plugin.Plugin, flags map[string]config.Plugin, options ...func(*plugin.Services)) fixture {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.sqlite"))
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
	jobs := queue.New(ctx, db, files, hub, jobsProviders)
	server := httptest.NewUnstartedServer(nil)
	origin := "http://" + server.Listener.Addr().String()
	services := plugin.Services{Store: db, Radiance: client, Background: radiance.NewBackground(client.FleetLoad, radiance.Window{}, 6000), Queue: jobs, Media: files, PublicURL: origin, Assistant: &radiance.Assistant{}}
	for _, option := range options {
		option(&services)
	}
	enabled, err := plugin.Load(ctx, registered, flags, services, hub)
	if err != nil {
		t.Fatal(err)
	}
	if cloud := enabled["cloud"].Cloud; cloud != nil {
		services.Assistant.CloudChat = cloud.Chat
	}
	jobs.SetPrepare(enabled["library"].Prepare)
	jobs.SetExpand(enabled["library"].Expand)
	plugin.AddProviders(jobsProviders, enabled)
	var tasks sync.WaitGroup
	for _, part := range enabled {
		for _, task := range part.Tasks {
			tasks.Go(func() { task(ctx) })
		}
	}
	t.Cleanup(func() { cancel(); tasks.Wait(); jobs.Wait() })
	server.Config.Handler = httpapi.API{DB: db, Auth: authn, Events: hub, Media: files, Queue: jobs, Radiance: client, Plugins: enabled, PublicURL: origin, Version: "fixture"}.Handler()
	server.Start()
	t.Cleanup(func() { server.CloseClientConnections(); server.Close() })
	jar, _ := cookiejar.New(nil)
	f := fixture{url: server.URL, client: &http.Client{Jar: jar, Timeout: 8 * time.Second}, db: db, files: files}
	request(t, f, "GET", "/api/me", "", nil, 200).Body.Close()
	return f
}

type libraryItem struct {
	ID, Name string
	Version  int64
}

func TestLibraryVersionsInboxAndRadiance(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			io.WriteString(w, `{"data":[{"id":"qwen-image-2.1-iq8r","capabilities":{"image_generation":true}}]}`)
		case "GET /v1/loras":
			if r.URL.Query().Get("model") != "qwen-image-2.1-iq8r" {
				http.Error(w, "model missing", 400)
				return
			}
			io.WriteString(w, `{"data":[{"id":"fixture-adapter"}]}`)
		case "POST /v1/loras/validate":
			var args struct {
				Model string
				LoRAs []string
			}
			if json.NewDecoder(r.Body).Decode(&args) != nil || len(args.LoRAs) != 1 || args.Model != "qwen-image-2.1-iq8r" {
				http.Error(w, "bad adapter request", 400)
				return
			}
			io.WriteString(w, `{"compatibility":"compatible"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	base := "/api/plugins/library"
	type modelList struct {
		Data []struct{ Preset *libraryItem }
	}
	models := readJSON[modelList](t, request(t, f, "GET", base+"/models", "", nil, 200))
	if len(models.Data) != 1 || models.Data[0].Preset == nil || models.Data[0].Preset.Version != 1 {
		t.Fatal("model preset not seeded")
	}
	target := base + "/items/models/qwen-image-2.1-iq8r"
	edit := `{"version":1,"name":"Updated Model","data":{"kind":"image","defaults":{"size":"512x512","num_inference_steps":18}}}`
	ev := stream(t, f, "")
	saved := readJSON[libraryItem](t, request(t, f, "PUT", target, edit, nil, 200))
	if saved.Version != 2 {
		t.Fatal("version did not increase")
	}
	eventOf(t, ev, "library.item.saved")
	request(t, f, "PUT", target, edit, nil, 409).Body.Close()
	p := readJSON[struct{ ID string }](t, request(t, f, "POST", base+"/proposals", `{"kind":"templates","id":"scene","name":"Forest Scene","data":{"instruction":"Describe the setting."}}`, nil, 201))
	request(t, f, "POST", base+"/proposals/"+p.ID+"/decision", `{"version":1,"decision":"accept"}`, nil, 200).Body.Close()
	request(t, f, "POST", base+"/proposals/"+p.ID+"/decision", `{"version":1,"decision":"decline"}`, nil, 409).Body.Close()
	list := readJSON[pages[libraryItem]](t, request(t, f, "GET", base+"/items/templates?q=Forest", "", nil, 200))
	if len(list.Items) != 1 || list.Items[0].ID != "scene" {
		t.Fatalf("proposal created wrong result: %+v", list.Items)
	}
	request(t, f, "DELETE", base+"/items/templates/scene?version=1", "", nil, 204).Body.Close()
	request(t, f, "GET", base+"/loras?model=qwen-image-2.1-iq8r", "", nil, 200).Body.Close()
	request(t, f, "PUT", base+"/items/presets/crisp", `{"name":"Crisp","data":{"model":"qwen-image-2.1-iq8r","settings":{"size":"384x384"}}}`, nil, 201).Body.Close()
	withPresets := readJSON[struct {
		Data []struct{ Presets []libraryItem }
	}](t, request(t, f, "GET", base+"/models", "", nil, 200))
	if len(withPresets.Data) != 1 || len(withPresets.Data[0].Presets) != 1 {
		t.Fatal("model presets were not merged")
	}
	check := readJSON[struct{ Compatibility string }](t, request(t, f, "POST", base+"/loras/validate", `{"model":"qwen-image-2.1-iq8r","loras":["fixture-adapter"]}`, nil, 200))
	if check.Compatibility != "compatible" {
		t.Fatal("adapter validation was not forwarded")
	}
	request(t, f, "PUT", base+"/items/models/aaa-fixture", `{"name":"Restricted","uncensored":true,"data":{"kind":"image"}}`, nil, 201).Body.Close()
	request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	visible := readJSON[pages[libraryItem]](t, request(t, f, "GET", base+"/items/models?limit=1", "", nil, 200))
	if len(visible.Items) != 1 || visible.Items[0].ID != "qwen-image-2.1-iq8r" || visible.NextCursor != "" {
		t.Fatalf("model pagination exposed a restricted preset or cursor: %+v", visible)
	}
}

func TestChatStreamsAndUsesStudioToolContract(t *testing.T) {
	fakeFFmpeg(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"chat-fixture","capabilities":{"chat":true,"tools":true}},{"id":"qwen-image-2.1-iq8r","capabilities":{"image_generation":true}}]}`)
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
				writeChunk(`{"choices":[{"delta":{"content":"\"Friendly Greeting\""},"finish_reason":"stop"}]}`)
			case last.Content == "rewrite this":
				writeChunk(`{"choices":[{"delta":{"content":"A clear prompt."},"finish_reason":"stop"}]}`)
			case last.Content == "make an image":
				generation := false
				for _, tool := range body.Tools {
					generation = generation || tool.Function.Name == "generate"
				}
				if !generation {
					http.Error(w, "generation unavailable", 400)
					return
				}
				// Queue controls before the generation must not use up the reply's generation limit.
				for i := range 4 {
					writeChunk(fmt.Sprintf(`{"choices":[{"delta":{"tool_calls":[{"index":%d,"id":"control%d","type":"function","function":{"name":"queue_control","arguments":"{\"action\":\"clear_failed\"}"}}]}}]}`, i, i))
				}
				writeChunk(`{"choices":[{"delta":{"tool_calls":[{"index":4,"id":"call1","type":"function","function":{"name":"generate","arguments":"{\"kind\":\"image\",\"models\":[\"qwen-image-2.1-iq8r\"],"}}]}}]}`)
				writeChunk(`{"choices":[{"delta":{"tool_calls":[{"index":4,"function":{"arguments":"\"prompt\":\"A gum tree\"}"}}]},"finish_reason":"tool_calls"}]}`)
			default:
				reads := false
				for _, tool := range body.Tools {
					if tool.Function.Name == "generate" || tool.Function.Name == "reuse" || tool.Function.Name == "gallery" {
						http.Error(w, "generation offered without consent", 400)
						return
					}
					reads = reads || tool.Function.Name == "status"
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
	request(t, f, "POST", path+"/messages", `{"content":"make an image","allowGeneration":true}`, nil, 202).Body.Close()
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
	if made, err := f.db.Media(t.Context(), 1, done.ResultIDs[0]); err != nil || made.Origin != "chat" || made.OriginRef != conversation.ID ||
		!strings.HasPrefix(made.SetID, "chat:"+conversation.ID+":") {
		t.Fatalf("a chat's result should name its conversation and turn: %+v %v", made, err)
	}
	tools := readJSON[map[string]radiance.ToolDefinition](t, request(t, f, "GET", base+"/tools", "", nil, 200))
	for _, name := range []string{"generate", "status", "search", "result", "gallery", "queue", "queue_control", "reuse", "library",
		"presets", "save_preset", "rewrite_prompt", "suggest_prompt", "animate", "edit_image", "more_like_this", "preferences"} {
		if tools[name].Name != name {
			t.Fatalf("missing %s in catalogue: %+v", name, tools)
		}
	}
	for _, name := range []string{"trash", "delete_preset", "library_edit", "upload"} {
		if tools[name].Name != "" {
			t.Fatalf("Chat offered the MCP-only tool %s", name)
		}
	}
	written := readJSON[map[string]string](t, request(t, f, "POST", base+"/tools/rewrite_prompt", `{"model":"chat-fixture","prompt":"rewrite this"}`, nil, 200))
	if written["text"] != "A clear prompt." {
		t.Fatalf("prompt assistant response: %+v", written)
	}
}

func TestPromptAssistantKeepsToWhatTheModelTakes(t *testing.T) {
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
	request(t, f, "POST", path, `{"action":"song","model":"fixture-chat","generationModel":"fixture-image","prompt":"a gum tree"}`, nil, 400).Body.Close()
	song := readJSON[draft](t, request(t, f, "POST", path, `{"action":"song","model":"fixture-chat","generationModel":"fixture-video","prompt":"a gum tree"}`, nil, 200))
	if song.Text == "" {
		t.Fatal("the song guide returned no text")
	}
}

func TestPromptAssistantWaitsForAColdChatModel(t *testing.T) {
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

func TestWritersFollowTheirLibraryInstruction(t *testing.T) {
	fake := radiancefake.New()
	var system atomic.Value
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			body, _ := io.ReadAll(r.Body)
			var input struct{ Messages []struct{ Content string } }
			if json.Unmarshal(body, &input) == nil && len(input.Messages) > 0 {
				system.Store(input.Messages[0].Content)
			}
			r.Body = io.NopCloser(strings.NewReader(string(body)))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	const builtin = "Rewrite the visual generation prompt so the model renders it well."
	rewrite := func(want string) {
		t.Helper()
		request(t, f, "POST", "/api/plugins/chat/assistant", `{"action":"rewrite","model":"`+radiancefake.ChatModel+`","prompt":"a forest"}`, nil, 200).Body.Close()
		if sent, _ := system.Load().(string); !strings.HasPrefix(sent, want) {
			t.Fatalf("the writer sent %q, want it to start %q", sent, want)
		}
	}
	rewrite(builtin)
	listed := readJSON[pages[libraryItem]](t, request(t, f, "GET", "/api/plugins/library/items/templates?q=Improve%20Prompt", "", nil, 200))
	if len(listed.Items) != 1 || listed.Items[0].ID != "rewrite" || listed.Items[0].Version != 0 {
		t.Fatalf("the built-in is not listed unsaved: %+v", listed.Items)
	}
	request(t, f, "PUT", "/api/plugins/library/items/templates/rewrite", `{"name":"Improve Prompt","data":{"instruction":"Rewrite it as a haiku."}}`, nil, 201).Body.Close()
	rewrite("Rewrite it as a haiku.")
	request(t, f, "DELETE", "/api/plugins/library/items/templates/rewrite?version=1", "", nil, 204).Body.Close()
	rewrite(builtin)
}
