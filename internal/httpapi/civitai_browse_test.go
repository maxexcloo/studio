package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
)

func TestCivitaiBrowseFiltersCacheAndBackOff(t *testing.T) {
	t.Parallel()
	var models, images atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch r.URL.Path {
		case "/models":
			// As Civitai: an unknown creator is a 404, and a search pages by cursor only.
			if q.Get("username") == "nobody" || q.Has("query") && q.Has("page") {
				http.NotFound(w, r)
				return
			} else if q.Has("query") {
				io.WriteString(w, `{"items":[]}`)
				return
			}
			models.Add(1)
			if !slices.Equal(q["types"], []string{"LoCon", "VAE"}) || !slices.Equal(q["baseModels"], []string{"SDXL 1.0", "Flux.1 D"}) ||
				q.Get("tag") != "landscape" || q.Get("nsfw") != "false" {
				http.Error(w, "unexpected model filters "+r.URL.RawQuery, 400)
				return
			}
			io.WriteString(w, `{"items":[{"id":42,"name":"Fixture","type":"LoCon","description":"<p>Gum trees</p>","stats":{"downloadCount":9,"thumbsUpCount":3,"rating":4.5,"ratingCount":2},"allowDerivatives":true,"modelVersions":[{"id":11,"baseModel":"SDXL 1.0","trainedWords":["gum tree"],"images":[{"url":"https://image.civitai.test/pg.png","nsfwLevel":1},{"url":"https://image.civitai.test/r.png","nsfwLevel":4},{"url":"https://image.civitai.test/x.png","nsfwLevel":8}]}]}]}`)
		case "/images":
			images.Add(1)
			// As Civitai: the media listing refuses a base model its enums list, naming those it takes.
			if slices.Contains(q["baseModels"], "Newer") {
				w.WriteHeader(400)
				io.WriteString(w, `{"error":{"name":"ZodError","message":"[{\"code\":\"invalid_value\",\"values\":[\"SDXL 1.0\"],\"path\":[\"baseModels\",1]}]"}}`)
				return
			}
			if q.Get("browsingLevel") == "31" {
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			if q.Has("tags") {
				if q.Get("tags") != "77" || q.Get("withTags") != "true" {
					http.Error(w, "unexpected tag filter "+r.URL.RawQuery, 400)
					return
				}
				io.WriteString(w, `{"items":[{"id":3,"url":"https://image.civitai.test/c.png","nsfwLevel":1,"tags":[{"id":77,"name":"moss"},{"id":0,"name":"broken"}]}]}`)
				return
			}
			io.WriteString(w, `{"items":[{"id":1,"url":"https://image.civitai.test/a.png","nsfwLevel":1},{"id":2,"url":"https://image.civitai.test/b.png","nsfwLevel":8}]}`)
		case "/enums":
			io.WriteString(w, `{"ActiveBaseModel":["SDXL 1.0","Flux.1 D"]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL, "api-key-env": "STUDIO_TEST_CIVITAI"}}})
	const c = "/api/plugins/civitai"
	path := c + "/models?kind=locon&kind=vae&baseModel=SDXL+1.0&baseModel=Flux.1+D&tag=landscape&rating=3"
	for range 2 {
		list := apitest.ReadJSON[struct {
			Items []struct {
				Description string
				Stats       struct{ DownloadCount int }
				Versions    []struct {
					TrainedWords []string
					Images       []struct{ URL string }
				} `json:"modelVersions"`
			}
		}](t, apitest.Request(t, f, "GET", path, "", nil, 200))
		if len(list.Items) != 1 || list.Items[0].Stats.DownloadCount != 9 || list.Items[0].Description != "" ||
			list.Items[0].Versions[0].TrainedWords != nil || len(list.Items[0].Versions[0].Images) != 1 ||
			list.Items[0].Versions[0].Images[0].URL != "https://image.civitai.test/pg.png" {
			t.Fatalf("listing should keep only tile fields: %+v", list)
		}
	}
	if models.Load() != 1 {
		t.Fatalf("Civitai answers were not shared: %d requests", models.Load())
	}
	apitest.Request(t, f, "GET", c+"/models?kind=checkpoint", "", nil, 400).Body.Close()
	apitest.Request(t, f, "GET", c+"/models?q=gum", "", nil, 200).Body.Close()
	apitest.Request(t, f, "GET", c+"/models?username=nobody", "", nil, 200).Body.Close()
	safe := apitest.ReadJSON[struct{ Items []struct{ ID int } }](t, apitest.Request(t, f, "GET", c+"/media?rating=1", "", nil, 200))
	if len(safe.Items) != 1 || safe.Items[0].ID != 1 {
		t.Fatalf("rating levels were not applied: %+v", safe)
	}
	tagged := apitest.ReadJSON[struct {
		Items []struct {
			ID   int
			Tags []struct {
				ID   int
				Name string
			}
		}
	}](t, apitest.Request(t, f, "GET", c+"/media?rating=1&tagId=77", "", nil, 200))
	if len(tagged.Items) != 1 || len(tagged.Items[0].Tags) != 1 || tagged.Items[0].Tags[0].Name != "moss" {
		t.Fatalf("tag filter: %+v", tagged)
	}
	apitest.Request(t, f, "GET", c+"/media?tagId=moss", "", nil, 400).Body.Close()
	// A base model the media listing refuses is left out, and alone it lists nothing.
	based := apitest.ReadJSON[struct{ Items []struct{ ID int } }](t, apitest.Request(t, f, "GET", c+"/media?rating=1&baseModel=SDXL+1.0&baseModel=Newer", "", nil, 200))
	only := apitest.ReadJSON[struct{ Items []struct{ ID int } }](t, apitest.Request(t, f, "GET", c+"/media?rating=1&baseModel=Newer", "", nil, 200))
	if len(based.Items) != 1 || len(only.Items) != 0 || images.Load() != 4 {
		t.Fatalf("refused base model: %+v %+v after %d requests", based, only, images.Load())
	}
	enums := apitest.ReadJSON[struct{ BaseModels []string }](t, apitest.Request(t, f, "GET", c+"/enums", "", nil, 200))
	if len(enums.BaseModels) != 2 {
		t.Fatalf("base models: %+v", enums)
	}
	apitest.Request(t, f, "GET", c+"/media", "", nil, 503).Body.Close()
	apitest.Request(t, f, "GET", c+"/media?rating=2", "", nil, 503).Body.Close()
	if images.Load() != 5 {
		t.Fatalf("Studio kept asking Civitai while it was limiting requests: %d", images.Load())
	}
}
