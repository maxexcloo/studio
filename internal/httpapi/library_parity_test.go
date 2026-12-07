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
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/plugins/reddit"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestLibraryHistoryMergeAndAdapterActivation(t *testing.T) {
	fakeFFmpeg(t)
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
			chatReply(w, `["Cedar","Rowan"]`)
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
	f := pluginStudio(t, provider.URL, map[string]plugin.Plugin{"library": library.Plugin{}}, map[string]config.Plugin{
		"library": {Enabled: true, Settings: map[string]any{"adapter-paths": map[string]string{"fixture-adapter": "/worker/adapters/fixture.safetensors"}}},
	}, func(s *plugin.Services) { s.Models.Vision = "vision-fixture" })
	base := "/api/plugins/library"
	request(t, f, "PUT", base+"/items/models/image-fixture", `{"name":"Forest","data":{"kind":"image","target":1}}`, nil, 201).Body.Close()
	request(t, f, "PUT", base+"/items/models/vision-fixture", `{"name":"Forest","data":{"kind":"image","fromSource":2}}`, nil, 201).Body.Close()
	duplicates := readJSON[map[string][]libraryItem](t, request(t, f, "GET", base+"/duplicates/models", "", nil, 200))
	if len(duplicates["forest"]) != 2 {
		t.Fatalf("expected both models in the duplicate group, got %+v", duplicates)
	}
	merge := `{"target":{"id":"image-fixture","version":1},"sources":[{"id":"vision-fixture","version":1}]}`
	saved := readJSON[struct {
		libraryItem
		Data map[string]any
	}](t, request(t, f, "POST", base+"/merge/models", merge, nil, 200))
	if saved.Version != 2 || saved.Data["target"] != 1.0 || saved.Data["fromSource"] != 2.0 {
		t.Fatalf("merged model lost settings or version: %+v", saved)
	}
	request(t, f, "POST", base+"/merge/models", merge, nil, 409).Body.Close()
	request(t, f, "GET", base+"/items/models/vision-fixture", "", nil, 404).Body.Close()
	history := readJSON[struct {
		Versions []struct {
			libraryItem
			SavedBy string
		}
	}](t, request(t, f, "GET", base+"/versions/models/image-fixture", "", nil, 200))
	if len(history.Versions) != 2 || history.Versions[0].Version != 2 || history.Versions[1].Version != 1 || history.Versions[0].SavedBy != "Studio" {
		t.Fatalf("unexpected history %+v", history)
	}
	revert := readJSON[struct {
		libraryItem
		Data map[string]any
	}](t, request(t, f, "POST", base+"/versions/models/image-fixture", `{"version":2,"from":1}`, nil, 200))
	if revert.Version != 3 || revert.Data["fromSource"] != nil {
		t.Fatalf("revert did not restore original model: %+v", revert)
	}
	restored := readJSON[libraryItem](t, request(t, f, "POST", base+"/versions/models/vision-fixture", `{"from":1}`, nil, 200))
	if restored.Version != 2 {
		t.Fatalf("restored model recycled its version: %+v", restored)
	}
	request(t, f, "PUT", base+"/items/guides/forest", `{"name":"Forest","data":{"instruction":"Describe the forest."}}`, nil, 201).Body.Close()
	request(t, f, "PUT", base+"/items/guide-bindings/forest", `{"name":"Forest Binding","data":{"guide":"forest","model":"image-fixture","task":"rewrite"}}`, nil, 201).Body.Close()
	bound := readJSON[struct{ Guides []libraryItem }](t, request(t, f, "GET", base+"/guides/bound?model=image-fixture&task=rewrite", "", nil, 200))
	if len(bound.Guides) != 1 || bound.Guides[0].ID != "forest" {
		t.Fatalf("binding did not resolve its guide: %+v", bound)
	}
	ev := stream(t, f, "")
	request(t, f, "POST", base+"/loras/activation", `{"id":"fixture-adapter"}`, nil, 200).Body.Close()
	eventOf(t, ev, "library.adapter.changed")
	request(t, f, "DELETE", base+"/loras/activation", `{"id":"fixture-adapter"}`, nil, 200).Body.Close()
	request(t, f, "POST", base+"/loras/activation", `{"id":"unconfigured"}`, nil, 404).Body.Close()
	image, err := f.files.Ingest(t.Context(), "person-fixture", media.Input{
		Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png", Params: json.RawMessage(`{}`)},
		Body:   io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(png))),
	})
	if err != nil {
		t.Fatal(err)
	}
	ideas := func() string {
		form, _ := json.Marshal(map[string]any{"assetIds": []int64{image.ID}, "avoid": []string{"Cedar"}})
		return string(form)
	}()
	request(t, f, "POST", base+"/people/ideas", ideas, nil, 404).Body.Close()
	if _, err := f.db.AddReference(t.Context(), 1, image.ID); err != nil {
		t.Fatal(err)
	}
	names := readJSON[struct{ Options []string }](t, request(t, f, "POST", base+"/people/ideas", ideas, nil, 200))
	if len(names.Options) != 1 || names.Options[0] != "Rowan" {
		t.Fatalf("character suggestions ignored preferences: %+v", names.Options)
	}
	looks := readJSON[struct{ Description string }](t, request(t, f, "POST", base+"/people/describe", fmt.Sprintf(`{"mediaId":%d}`, image.ID), nil, 200))
	if looks.Description == "" {
		t.Fatal("a person's looks were not described")
	}
}

func TestCivitaiAndRedditDiscoveryParity(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture-token")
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
		case "/img/gum.png":
			w.Header().Set("Content-Type", "image/png")
			io.Copy(w, base64.NewDecoder(base64.StdEncoding, strings.NewReader(png)))
		default:
			http.NotFound(w, r)
		}
	}))
	defer provider.Close()
	f := pluginStudio(t, provider.URL,
		map[string]plugin.Plugin{"library": library.Plugin{}, "civitai": civitai.Plugin{}, "reddit": reddit.Plugin{}},
		map[string]config.Plugin{
			"library": {Enabled: true},
			"civitai": {Enabled: true, Settings: map[string]any{"url": provider.URL + "/civitai", "api-key-env": "STUDIO_TEST_CIVITAI"}},
			"reddit":  {Enabled: true, Settings: map[string]any{"redlib-url": provider.URL}},
		})
	request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	c := "/api/plugins/civitai"
	page := readJSON[pages[struct{ ID int }]](t, request(t, f, "GET", c+"/media?kind=video&sort=Newest&q=GUM", "", nil, 200))
	if len(page.Items) != 1 || page.Items[0].ID != 6 || page.NextCursor != "later" {
		t.Fatalf("media filters did not preserve the cursor: %+v", page)
	}
	request(t, f, "GET", c+"/media/8", "", nil, 404).Body.Close()
	request(t, f, "POST", c+"/model-versions/38/import", "", nil, 201).Body.Close()
	request(t, f, "POST", c+"/models/42/link", `{"model":"image-fixture"}`, nil, 200).Body.Close()
	model := readJSON[struct {
		Installed bool
		Versions  []struct{ Imported bool } `json:"modelVersions"`
	}](t, request(t, f, "GET", c+"/models/42", "", nil, 200))
	if !model.Installed || len(model.Versions) != 1 || !model.Versions[0].Imported {
		t.Fatalf("expected independently installed model and imported version: %+v", model)
	}
	request(t, f, "PUT", c+"/bookmarks/media/6", "", nil, 204).Body.Close()
	saved := readJSON[struct{ Items []struct{ ID int } }](t, request(t, f, "GET", c+"/bookmarks", "", nil, 200))
	if len(saved.Items) != 1 || saved.Items[0].ID != 6 {
		t.Fatalf("Civitai bookmark not found: %+v", saved)
	}
	r := "/api/plugins/reddit"
	// Recreate with AI imports the post's image without a prompt, titled as the post.
	imported := readJSON[store.Media](t, request(t, f, "POST", r+"/posts/po12/import",
		`{"index":0,"kind":"image","path":"/img/gum.png","title":"Gum Tree","author":"fixture","subreddit":"AustralianPlants"}`, nil, 201))
	if imported.Prompt != "" || imported.Title != "Gum Tree" || imported.Kind != "image" {
		t.Fatalf("unexpected Reddit import: %+v", imported)
	}
	request(t, f, "PUT", r+"/bookmarks/post/po12?list=Plants", "", nil, 204).Body.Close()
	plants := readJSON[struct{ Items []struct{ ID string } }](t, request(t, f, "GET", r+"/bookmarks?list=Plants", "", nil, 200))
	if len(plants.Items) != 1 || plants.Items[0].ID != "po12" {
		t.Fatalf("Reddit bookmark not found: %+v", plants)
	}
}

func TestLoRAPreviewUsesValidatedAdapterAndQueue(t *testing.T) {
	fakeFFmpeg(t)
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	const path = "/api/plugins/library/loras/previews"
	request(t, f, "POST", path, `{"id":"missing","model":"fixture-image","prompt":"test"}`, nil, 404).Body.Close()
	events := stream(t, f, "")
	job := readJSON[store.Job](t, request(t, f, "POST", path,
		`{"id":"fixture-adapter","model":"fixture-image","prompt":"a gum tree","weight":0.4}`, nil, 202))
	done := eventOf(t, events, "job.done")
	var result store.Job
	if err := json.Unmarshal(done.data, &result); err != nil || result.ID != job.ID || len(result.ResultIDs) != 1 {
		t.Fatalf("preview did not complete: %s %v", done.data, err)
	}
	item := readJSON[store.Media](t, request(t, f, "GET", fmt.Sprint("/api/media/", result.ResultIDs[0]), "", nil, 200))
	if !strings.Contains(string(item.Params), `"weight":0.4`) {
		t.Fatalf("the request lost the adapter: %s", item.Params)
	}
	// Radiance checks adapters only against a loaded model; for a cold one they stay unchecked and
	// the job checks them when it runs.
	unchecked := readJSON[struct{ Compatibility string }](t, request(t, f, "POST", "/api/plugins/library/loras/validate",
		`{"model":"fixture-cold","loras":["fixture-adapter"]}`, nil, 200))
	if unchecked.Compatibility != "unchecked" {
		t.Fatalf("a cold model's adapters: %+v", unchecked)
	}
	fix := readJSON[struct{ Text string }](t, request(t, f, "POST", "/api/plugins/chat/assistant",
		`{"action":"fix","model":"fixture-chat","prompt":"a gum tree","issue":"The branches are cut off"}`, nil, 200))
	if fix.Text == "" {
		t.Fatal("the issue assistant returned no revised prompt")
	}
	check := readJSON[struct{ Status, Issue string }](t, request(t, f, "POST", "/api/plugins/chat/assistant/inspect",
		fmt.Sprintf(`{"model":"fixture-chat","mediaId":%d}`, item.ID), nil, 200))
	if check.Status != "issue" || check.Issue != "The upper branches are cropped." {
		t.Fatalf("wrong visual inspection: %+v", check)
	}
}
