package civitai_test

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
)

func TestCivitaiSavedItemsAndLists(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}},
		map[string]config.Plugin{"civitai": {Enabled: true, Settings: map[string]any{"url": "http://127.0.0.1:1", "api-key-env": "STUDIO_TEST_CIVITAI"}}})
	const c = "/api/plugins/civitai"
	type list struct {
		ID   int64
		Name string
	}
	type saved struct {
		Items []struct {
			Kind, Note string
			ID         int64
			Lists      []int64
		}
		Lists []list
	}
	read := func() saved {
		return apitest.ReadJSON[saved](t, apitest.Request(t, f, "GET", c+"/bookmarks", "", nil, 200))
	}
	change := func(status int, format string, args ...any) {
		t.Helper()
		apitest.Request(t, f, "POST", c+"/bookmarks", fmt.Sprintf(format, args...), nil, status).Body.Close()
	}
	moss := apitest.ReadJSON[list](t, apitest.Request(t, f, "POST", c+"/lists", `{"name":" Moss "}`, nil, 200))
	ferns := apitest.ReadJSON[list](t, apitest.Request(t, f, "POST", c+"/lists", `{"name":"Ferns"}`, nil, 200))
	apitest.Request(t, f, "POST", c+"/lists", `{"name":"moss"}`, nil, 409).Body.Close()
	apitest.Request(t, f, "POST", c+"/lists", `{"name":" "}`, nil, 400).Body.Close()

	change(204, `{"items":[{"kind":"model","id":42,"note":"Try at 0.6"},{"kind":"media","id":6}],"add":%d}`, moss.ID)
	// Saving again keeps the note; add with from moves.
	change(204, `{"items":[{"kind":"model","id":42}],"add":%d,"from":%d}`, ferns.ID, moss.ID)
	got := read()
	if len(got.Lists) != 2 || got.Lists[0].Name != "Ferns" || got.Lists[1].Name != "Moss" || len(got.Items) != 2 ||
		got.Items[0].ID != 42 || got.Items[0].Note != "Try at 0.6" || len(got.Items[0].Lists) != 1 || got.Items[0].Lists[0] != ferns.ID ||
		len(got.Items[1].Lists) != 1 || got.Items[1].Lists[0] != moss.ID {
		t.Fatalf("saved: %+v", got)
	}
	change(400, `{"items":[{"kind":"post","id":1}]}`)
	change(404, `{"items":[{"kind":"model","id":43}],"add":999}`)
	change(204, `{"items":[{"kind":"model","id":42,"lists":[%d,%d]}]}`, moss.ID, ferns.ID)
	apitest.Request(t, f, "PUT", c+fmt.Sprintf("/lists/%d", moss.ID), `{"name":"Mosses"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", c+"/lists/999", `{"name":"Nobody"}`, nil, 404).Body.Close()
	apitest.Request(t, f, "DELETE", c+fmt.Sprintf("/lists/%d", ferns.ID), "", nil, 204).Body.Close()
	change(204, `{"items":[{"kind":"media","id":6}],"remove":true}`)
	got = read()
	if len(got.Lists) != 1 || got.Lists[0].Name != "Mosses" || len(got.Items) != 1 || len(got.Items[0].Lists) != 1 || got.Items[0].Lists[0] != moss.ID {
		t.Fatalf("after deleting a list and an item: %+v", got)
	}
}
