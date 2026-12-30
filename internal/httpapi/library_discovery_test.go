package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestLibraryHistoryMergeAndAdapterActivation(t *testing.T) {
	t.Parallel()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"image-fixture","capabilities":{"image_generation":true}},{"id":"vision-fixture","capabilities":{"chat":true,"vision":true}}]}`)
		case "/v1/chat/completions":
			var args struct {
				Model    string
				Messages []struct{ Content []struct{ Type string } }
			}
			if json.NewDecoder(r.Body).Decode(&args) != nil || args.Model != "vision-fixture" || len(args.Messages) != 1 ||
				len(args.Messages[0].Content) != 2 || args.Messages[0].Content[1].Type != "image_url" {
				http.Error(w, "expected a single attached character image", 400)
				return
			}
			apitest.ChatReply(w, `["Cedar","Rowan"]`)
		case "/v1/load_lora_adapter", "/v1/unload_lora_adapter":
			var args map[string]string
			if json.NewDecoder(r.Body).Decode(&args) != nil || args["lora_name"] != "fixture-adapter" {
				http.Error(w, "invalid adapter request", http.StatusBadRequest)
				return
			}
			path, hasPath := args["lora_path"]
			action := "loaded"
			if r.URL.Path == "/v1/unload_lora_adapter" {
				action = "unloaded"
			}
			if action == "loaded" && path != "/worker/adapters/fixture.safetensors" || action == "unloaded" && hasPath {
				http.Error(w, "invalid adapter path", http.StatusBadRequest)
				return
			}
			json.NewEncoder(w).Encode(map[string]string{"action": action, "lora_name": args["lora_name"]})
		default:
			http.NotFound(w, r)
		}
	}))
	defer provider.Close()
	f := apitest.PluginStudio(t, provider.URL,
		map[string]plugin.Plugin{"library": library.Plugin{AdapterPaths: map[string]string{"fixture-adapter": "/worker/adapters/fixture.safetensors"}}},
		map[string]config.Plugin{}, func(s *plugin.Services) { s.Models.Vision = "vision-fixture" })
	base := "/api/library"
	apitest.Request(t, f, "PUT", base+"/items/models/image-fixture", `{"name":"Forest","data":{"kind":"image","target":1}}`, nil, 201).Body.Close()
	apitest.Request(t, f, "PUT", base+"/items/models/vision-fixture", `{"name":"Forest","data":{"kind":"image","fromSource":2}}`, nil, 201).Body.Close()
	duplicates := apitest.ReadJSON[map[string][]libraryItem](t, apitest.Request(t, f, "GET", base+"/duplicates/models", "", nil, 200))
	if len(duplicates["forest"]) != 2 {
		t.Fatalf("expected both models in the duplicate group, got %+v", duplicates)
	}
	merge := `{"target":{"id":"image-fixture","version":1},"sources":[{"id":"vision-fixture","version":1}]}`
	saved := apitest.ReadJSON[struct {
		libraryItem
		Data map[string]any
	}](t, apitest.Request(t, f, "POST", base+"/merge/models", merge, nil, 200))
	if saved.Version != 2 || saved.Data["target"] != 1.0 || saved.Data["fromSource"] != 2.0 {
		t.Fatalf("merged model lost settings or version: %+v", saved)
	}
	apitest.Request(t, f, "POST", base+"/merge/models", merge, nil, 409).Body.Close()
	apitest.Request(t, f, "GET", base+"/items/models/vision-fixture", "", nil, 404).Body.Close()
	history := apitest.ReadJSON[struct {
		Versions []struct {
			libraryItem
			SavedBy string
		}
	}](t, apitest.Request(t, f, "GET", base+"/versions/models/image-fixture", "", nil, 200))
	if len(history.Versions) != 2 || history.Versions[0].Version != 2 || history.Versions[1].Version != 1 || history.Versions[0].SavedBy != "Studio" {
		t.Fatalf("unexpected history %+v", history)
	}
	ev := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", base+"/loras/activation", `{"id":"fixture-adapter"}`, nil, 200).Body.Close()
	apitest.EventOf(t, ev, "library.adapter.changed")
	apitest.Request(t, f, "DELETE", base+"/loras/activation", `{"id":"fixture-adapter"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", base+"/loras/activation", `{"id":"unconfigured"}`, nil, 404).Body.Close()
}

func TestCivitaiAndRedditDiscovery(t *testing.T) {
	t.Parallel()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"image-fixture","capabilities":{"image_generation":true}}]}`)
		case "/civitai/images":
			if query.Get("imageId") == "" && (query.Get("sort") != "Newest" || query.Get("type") != "video" || query.Get("withMeta") != "true") {
				http.Error(w, "missing media filters", 400)
				return
			}
			io.WriteString(w, `{"items":[{"id":6,"url":"https://fixtures.invalid/hills.mp4","nsfwLevel":1,"type":"video","meta":{"prompt":"A gum tree"}},{"id":7,"url":"https://fixtures.invalid/cloud.mp4","nsfwLevel":1,"type":"video","meta":{"prompt":"A cloud"}},{"id":8,"url":"https://fixtures.invalid/redacted.mp4","nsfwLevel":16,"type":"video","meta":{"prompt":"A gum tree"}}],"metadata":{"nextCursor":"later"}}`)
		case "/civitai/models/42":
			io.WriteString(w, `{"id":42,"name":"Fixture","type":"LORA","nsfw":false,"modelVersions":[{"id":38,"files":[{"name":"fixture.safetensors","type":"Model"}]}]}`)
		case "/civitai/model-versions/38":
			io.WriteString(w, `{"id":38,"modelId":42,"model":{"name":"Fixture","type":"LORA","nsfw":false},"files":[{"name":"fixture.safetensors","type":"Model"}]}`)
		case "/r/AustralianPlants/comments/po12.rss":
			io.WriteString(w, `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item><title>Gum Tree</title>`+
				`<link>https://redlib.example/r/AustralianPlants/comments/po12/gum/</link><author>fixture</author>`+
				`<content:encoded><![CDATA[<a href="https://redlib.example/img/gum.png"><img src="https://redlib.example/img/gum.png"/></a>]]></content:encoded></item></channel></rss>`)
		case "/img/gum.png":
			w.Header().Set("Content-Type", "image/png")
			io.Copy(w, base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))
		default:
			http.NotFound(w, r)
		}
	}))
	defer provider.Close()
	f := apitest.PluginStudio(t, provider.URL,
		map[string]plugin.Plugin{"library": library.Plugin{}, "civitai": civitai.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{

			"civitai": {Enabled: true, Settings: map[string]any{"url": provider.URL + "/civitai", "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"reddit":  {Enabled: true, Settings: map[string]any{"redlib-url": provider.URL}},
		})
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	c := "/api/plugins/civitai"
	page := apitest.ReadJSON[apitest.Pages[struct {
		ID         int
		Generation struct{ Prompt string }
	}]](t, apitest.Request(t, f, "GET", c+"/media?kind=video&sort=Newest", "", nil, 200))
	if len(page.Items) != 2 || page.Items[0].ID != 6 || page.Items[0].Generation.Prompt != "A gum tree" || page.NextCursor != "later" {
		t.Fatalf("media filters did not preserve the cursor: %+v", page)
	}
	apitest.Request(t, f, "GET", c+"/media/8", "", nil, 404).Body.Close()
	if err := records.Import(t.Context(), f.DB, []records.Entry{{Kind: "loras", ID: "fixture", Name: "Fixture", Data: json.RawMessage("{}")}}); err != nil {
		t.Fatal(err)
	}
	model := apitest.ReadJSON[struct {
		Imported bool
		Versions []struct {
			Imported  bool
			LibraryID string
		} `json:"modelVersions"`
	}](t, apitest.Request(t, f, "GET", c+"/models/42", "", nil, 200))
	if !model.Imported || len(model.Versions) != 1 || !model.Versions[0].Imported || model.Versions[0].LibraryID != "fixture" {
		t.Fatalf("a LoRA record should mark its Civitai version imported: %+v", model)
	}
	used := apitest.ReadJSON[struct {
		Items []struct {
			Ref, Name, LibraryID string
			Imported             bool
		}
	}](t, apitest.Request(t, f, "GET", c+"/resources?version=38&version=39&hash=ABCDEF0123", "", nil, 200))
	if len(used.Items) != 1 || used.Items[0].Ref != "38" || used.Items[0].Name != "Fixture" || !used.Items[0].Imported || used.Items[0].LibraryID != "fixture" {
		t.Fatalf("the models an image used: %+v", used)
	}
	apitest.Request(t, f, "GET", c+"/resources?hash=../models", "", nil, 400).Body.Close()
	r := "/api/plugins/reddit"
	// Recreate With AI imports the post's image without a prompt, titled as the post.
	imported := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "POST", r+"/posts/po12/import",
		`{"index":0,"subreddit":"AustralianPlants"}`, nil, 201))
	if imported.Prompt != "" || imported.Title != "Gum Tree" || imported.Kind != "image" {
		t.Fatalf("unexpected Reddit import: %+v", imported)
	}
	apitest.Request(t, f, "PUT", r+"/bookmarks/post/po12?list=Plants", "", nil, 204).Body.Close()
	plants := apitest.ReadJSON[struct{ Items []struct{ ID string } }](t, apitest.Request(t, f, "GET", r+"/bookmarks?list=Plants", "", nil, 200))
	if len(plants.Items) != 1 || plants.Items[0].ID != "po12" {
		t.Fatalf("Reddit bookmark not found: %+v", plants)
	}
}

func TestLoRAValidationAndAssistantInspection(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"fixture-image","request":{"prompt":"a gum tree"}}`, nil, 202))
	done := apitest.EventOf(t, events, "job.done")
	var result jobs.Job
	if err := json.Unmarshal(done.Data, &result); err != nil || result.ID != job.ID || len(result.Results) != 1 {
		t.Fatalf("the run did not complete: %s %v", done.Data, err)
	}
	item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", result.Results[0].ID), "", nil, 200))
	fix := apitest.ReadJSON[struct{ Text string }](t, apitest.Request(t, f, "POST", "/api/assistant",
		`{"action":"fix","model":"fixture-chat","prompt":"a gum tree","issue":"The branches are cut off"}`, nil, 200))
	if fix.Text == "" {
		t.Fatal("the issue assistant returned no revised prompt")
	}
	check := apitest.ReadJSON[struct{ Status, Issue string }](t, apitest.Request(t, f, "POST", "/api/assistant/inspect",
		fmt.Sprintf(`{"mediaId":%d}`, item.ID), nil, 200))
	if check.Status != "issue" || check.Issue != "The upper branches are cropped." {
		t.Fatalf("wrong visual inspection: %+v", check)
	}
}
