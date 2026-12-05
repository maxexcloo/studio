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
			io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"[\"Cedar\",\"Rowan\"]"}}]}`)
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
		"library": {Enabled: true, Settings: map[string]any{"adapter-paths": map[string]string{"fixture-adapter": "/worker/adapters/fixture.safetensors"}, "vision-model": "vision-fixture"}},
	})
	base := "/api/plugins/library"
	request(t, f, "PUT", base+"/items/profiles/a", `{"name":"Forest","data":{"target":1}}`, nil, 201).Body.Close()
	request(t, f, "PUT", base+"/items/profiles/b", `{"name":"Forest","data":{"fromSource":2}}`, nil, 201).Body.Close()
	duplicates := readJSON[map[string][]libraryItem](t, request(t, f, "GET", base+"/duplicates/profiles", "", nil, 200))
	if len(duplicates["forest"]) != 2 {
		t.Fatalf("expected both profiles in the duplicate group, got %+v", duplicates)
	}
	merge := `{"target":{"id":"a","version":1},"sources":[{"id":"b","version":1}]}`
	saved := readJSON[struct {
		libraryItem
		Data map[string]int
	}](t, request(t, f, "POST", base+"/merge/profiles", merge, nil, 200))
	if saved.Version != 2 || saved.Data["target"] != 1 || saved.Data["fromSource"] != 2 {
		t.Fatalf("merged profile lost settings or version: %+v", saved)
	}
	request(t, f, "POST", base+"/merge/profiles", merge, nil, 409).Body.Close()
	request(t, f, "GET", base+"/items/profiles/b", "", nil, 404).Body.Close()
	history := readJSON[struct{ Versions []libraryItem }](t, request(t, f, "GET", base+"/versions/profiles/a", "", nil, 200))
	if len(history.Versions) != 2 || history.Versions[0].Version != 2 || history.Versions[1].Version != 1 {
		t.Fatalf("unexpected history %+v", history)
	}
	revert := readJSON[struct {
		libraryItem
		Data map[string]int
	}](t, request(t, f, "POST", base+"/versions/profiles/a", `{"version":2,"from":1}`, nil, 200))
	if revert.Version != 3 || revert.Data["fromSource"] != 0 {
		t.Fatalf("revert did not restore original profile: %+v", revert)
	}
	restored := readJSON[libraryItem](t, request(t, f, "POST", base+"/versions/profiles/b", `{"from":1}`, nil, 200))
	if restored.Version != 2 {
		t.Fatalf("restored profile recycled its version: %+v", restored)
	}
	proposal := readJSON[struct{ ID, Status string }](t, request(t, f, "POST", base+"/imports/profiles/a/draft", `{"model":"image-fixture","kind":"image"}`, nil, 201))
	if proposal.Status != "pending" {
		t.Fatalf("import draft bypassed review: %+v", proposal)
	}
	request(t, f, "POST", base+"/proposals/"+proposal.ID+"/decision", `{"version":1,"decision":"accept"}`, nil, 200).Body.Close()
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
}

func TestCivitaiAndRedditDiscoveryParity(t *testing.T) {
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture-token")
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		post := `{"data":{"children":[{"data":{"id":"po12","title":"Gum Tree","author":"fixture","subreddit":"AustralianPlants","url_overridden_by_dest":"http://` + r.Host + `/gum.png"}}],"after":"t3_next"}}`
		query := r.URL.Query()
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"image-fixture","capabilities":{"image_generation":true}},{"id":"vision-fixture","capabilities":{"chat":true,"vision":true}}]}`)
		case "/v1/chat/completions":
			io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"A gum tree at sunrise."}}]}`)
		case "/civitai/images":
			if query.Get("imageId") == "" && (query.Get("sort") != "Newest" || query.Get("type") != "video" || query.Get("withMeta") != "true") {
				http.Error(w, "missing media filters", 400)
				return
			}
			io.WriteString(w, `{"items":[{"id":6,"url":"https://fixtures.invalid/hills.mp4","nsfwLevel":1,"type":"video","meta":{"prompt":"A gum tree"}},{"id":7,"url":"https://fixtures.invalid/cloud.mp4","nsfwLevel":1,"type":"video","meta":{"prompt":"A cloud"}},{"id":8,"url":"https://fixtures.invalid/redacted.mp4","nsfwLevel":16,"type":"video","meta":{"prompt":"A gum tree"}}],"metadata":{"nextCursor":"later"}}`)
		case "/civitai/models/42":
			io.WriteString(w, `{"id":42,"name":"Fixture","type":"LORA","nsfw":false,"modelVersions":[{"id":38}]}`)
		case "/civitai/model-versions/38":
			io.WriteString(w, `{"id":38,"modelId":42,"model":{"name":"Fixture","type":"LORA","nsfw":false}}`)
		case "/r/AustralianPlants/search.json":
			if query.Get("q") != "gum" || query.Get("sort") != "top" || query.Get("t") != "month" || query.Get("restrict_sr") != "on" {
				http.Error(w, "missing search filters", 400)
				return
			}
			io.WriteString(w, post)
		case "/comments/po12.json":
			io.WriteString(w, "["+post+"]")
		case "/gum.png":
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
			"civitai": {Enabled: true, Settings: map[string]any{"url": provider.URL + "/civitai", "api-token-env": "STUDIO_TEST_CIVITAI"}},
			"reddit":  {Enabled: true, Settings: map[string]any{"url": provider.URL, "vision-model": "vision-fixture"}},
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
	posts := readJSON[struct {
		Items []struct{ ID string }
		After string
	}](t, request(t, f, "GET", r+"/search?subreddit=AustralianPlants&q=gum&sort=top&period=month", "", nil, 200))
	if len(posts.Items) != 1 || posts.Items[0].ID != "po12" || posts.After != "t3_next" {
		t.Fatalf("unexpected Reddit search result: %+v", posts)
	}
	request(t, f, "GET", r+"/resolve?url=https%3A%2F%2Fredd.it%2Fpo12", "", nil, 200).Body.Close()
	result := readJSON[struct{ Prompt string }](t, request(t, f, "POST", r+"/posts/po12/recreate", "", nil, 200))
	if result.Prompt != "A gum tree at sunrise." {
		t.Fatalf("caption was not returned: %+v", result)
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
