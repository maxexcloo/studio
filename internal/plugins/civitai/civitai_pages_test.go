package civitai_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
)

func TestCivitaiPages(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": "http://127.0.0.1:1", "api-key-env": "STUDIO_TEST_CIVITAI"}}})
	const c = "/api/plugins/civitai/pages"
	for _, body := range []string{`{"name":"One","path":"/models/42"}`, `{"name":"Mature","path":"/images?rating=3"}`,
		`{"name":"Tagged","path":"/images?tag=moss"}`, `{"name":" ","path":"/models"}`, `{"name":"Away","path":"//evil.example/models"}`} {
		apitest.Request(t, f, "PUT", c+"/bad", body, nil, 400).Body.Close()
	}
	type list struct {
		Items []struct{ ID, Name, Path string }
	}
	apitest.Request(t, f, "PUT", c+"/b", `{"name":"Moss's Images","path":"/images?username=moss&sort=Newest"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", c+"/c", `{"name":"Mossy","path":"/videos?tag=moss&tagId=77"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", c+"/c", "", nil, 204).Body.Close()
	saved := apitest.ReadJSON[list](t, apitest.Request(t, f, "PUT", c+"/a", `{"name":" Gum LoRAs ","path":"/models?query=gum&types=lora"}`, nil, 200))
	if len(saved.Items) != 2 || saved.Items[0].Name != "Gum LoRAs" || saved.Items[1].Path != "/images?username=moss&sort=Newest" {
		t.Fatalf("pages: %+v", saved)
	}
	renamed := apitest.ReadJSON[list](t, apitest.Request(t, f, "PUT", c+"/a", `{"name":"Gum","path":"/models?query=gum&types=lora"}`, nil, 200))
	if len(renamed.Items) != 2 || renamed.Items[0].Name != "Gum" {
		t.Fatalf("rename: %+v", renamed)
	}
	apitest.Request(t, f, "DELETE", c+"/a", "", nil, 204).Body.Close()
	if left := apitest.ReadJSON[list](t, apitest.Request(t, f, "GET", c, "", nil, 200)); len(left.Items) != 1 || left.Items[0].ID != "b" {
		t.Fatalf("delete: %+v", left)
	}
}
