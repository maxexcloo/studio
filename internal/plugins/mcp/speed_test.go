package mcp_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/models"
)

// An image call that names no model is a draft, a Fast model at about 1K, unless the account's default
// or the call says otherwise; Quality and a named model run at the model's stock size.
func TestImagesStartAsDrafts(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	const fast, quality = radiancefake.ColdModel, radiancefake.ImageModel
	for _, model := range []string{fast, quality} {
		apitest.Request(t, f, "PUT", "/api/library/items/models/"+model, fmt.Sprintf(`{"name":%q,"data":{"kind":"image","size":"2048x2048"},"version":0,"review":true}`, model), nil, 201).Body.Close()
	}
	check := func(arguments, model, size string) {
		t.Helper()
		headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
			"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompt":"a pier","dry_run":true%s}}}`, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		var out struct {
			Plan []struct{ Model, Size string }
		}
		if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &out) != nil || len(out.Plan) != 1 {
			t.Fatalf("%s: %+v", arguments, reply)
		}
		if got := out.Plan[0]; got.Model != model || got.Size != size {
			t.Errorf("%s ran on %s at %q, want %s at %q", arguments, got.Model, got.Size, model, size)
		}
	}
	prefer := func(patch string) {
		t.Helper()
		apitest.Request(t, f, "PATCH", "/api/preferences", patch, nil, 200).Body.Close()
	}
	for _, unset := range []string{`{}`, `{"imageModel":"fast"}`} {
		prefer(unset)
		check(``, fast, "1024x1024")
		check(`,"aspect":"16:9"`, fast, "1360x768")
		check(`,"tier":"fast"`, fast, "1024x1024")
		// A size, or a resolution, asked for always wins.
		check(`,"size":"1536x1536"`, fast, "1536x1536")
		check(`,"settings":{"size":"1536x1536"}`, fast, "1536x1536")
		// No size leaves the model's own, and a shape alone takes its card's pixels.
		check(`,"tier":"quality"`, quality, "")
		check(`,"tier":"quality","aspect":"1:1"`, quality, "1024x1024")
		check(fmt.Sprintf(`,"models":[%q]`, quality), quality, "")
		check(fmt.Sprintf(`,"models":[%q]`, fast), fast, "")
		check(`,"models":["fast"]`, fast, "1024x1024")
	}
	prefer(`{"imageModel":"quality"}`)
	check(``, quality, "")
	check(`,"tier":"fast"`, fast, "1024x1024")
	prefer(fmt.Sprintf(`{"imageModel":%q}`, fast))
	check(``, fast, "")

	// The only Fast model doesn't edit, so an edit starts on another, in its picture's shape.
	prefer(`{"imageModel":""}`)
	picture := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "a pier"}})[0]
	check(fmt.Sprintf(`,"references":[%d]`, picture), quality, "")

	// A default gives way to its uncensored version while that can run, edits included, only for an
	// account that prefers those and may use them, and never a model named for the run.
	access := func(on bool) {
		t.Helper()
		apitest.Request(t, f, "PUT", "/api/me/features", fmt.Sprintf(`{"uncensoredModels":%t}`, on), nil, 200).Body.Close()
	}
	version := func(model, uncensored string) {
		t.Helper()
		apitest.Exec(t, f, `UPDATE library_items SET data=json_set(data,'$.uncensoredVersion',?) WHERE kind='models' AND id=?`, uncensored, model)
	}
	version(quality, fast)
	prefer(fmt.Sprintf(`{"imageModel":%q}`, quality))
	check(``, quality, "")
	prefer(`{"preferUncensored":true}`)
	check(``, fast, "")
	check(fmt.Sprintf(`,"models":[%q]`, quality), quality, "")
	check(fmt.Sprintf(`,"references":[%d]`, picture), quality, "")
	access(false)
	check(``, quality, "")
	access(true)
	check(``, fast, "")
	version(quality, "gone")
	check(``, quality, "")
}

// The app, the models tool and generate read one class for a model, and pick the same model for a
// class: the one Settings › Models names, else Studio's own pick among those switched on.
func TestFastAndQualityAreOneClassEverywhere(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	call := func(name, arguments string, target any) bool {
		t.Helper()
		headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
			"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if reply.IsError {
			return false
		}
		if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
			t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
		}
		return true
	}
	runsOn := func(arguments string) string {
		t.Helper()
		var out struct{ Plan []struct{ Model string } }
		if !call("generate", arguments, &out) || len(out.Plan) != 1 {
			return ""
		}
		return out.Plan[0].Model
	}
	type listed struct {
		Data []struct {
			ID           string
			Disabled     bool
			Capabilities struct{ Speed string }
		}
		Speeds map[string]map[string]string
	}
	app := func() (map[string]string, listed) {
		t.Helper()
		out := apitest.ReadJSON[listed](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
		speeds := map[string]string{}
		for _, m := range out.Data {
			speeds[m.ID] = m.Capabilities.Speed
		}
		return speeds, out
	}
	tool := func() map[string][]string {
		t.Helper()
		var out []struct {
			ID, Tier   string
			DefaultFor []string
		}
		if !call("models", `{"kind":"image"}`, &out) {
			t.Fatal("models failed")
		}
		of := map[string][]string{}
		for _, m := range out {
			of[m.ID] = append([]string{m.Tier}, m.DefaultFor...)
		}
		return of
	}
	record := func(model, data string, version int) {
		t.Helper()
		status := 200
		if version == 0 {
			status = 201
		}
		apitest.Request(t, f, "PUT", "/api/library/items/models/"+model, fmt.Sprintf(`{"name":%q,"data":%s,"version":%d,"review":true}`, model, data, version), nil, status).Body.Close()
	}

	speeds, catalogue := app()
	if speeds[radiancefake.ColdModel] != "fast" || speeds[radiancefake.ImageModel] != "quality" || speeds[radiancefake.ChatModel] != "" {
		t.Fatalf("the cards' classes: %v", speeds)
	}
	if got := tool(); got[radiancefake.ColdModel][0] != "fast" || got[radiancefake.ImageModel][0] != "quality" {
		t.Fatalf("the models tool's tiers: %v", got)
	}
	picks := catalogue.Speeds["image"]
	for tier, want := range map[string]string{"fast": picks["fast"], "turbo": picks["fast"], "quality": picks["quality"], "standard": picks["quality"]} {
		if got := runsOn(`{"prompt":"a pier","dry_run":true,"tier":"` + tier + `"}`); got == "" || got != want {
			t.Errorf("%s ran on %q, the app names %q", tier, got, want)
		}
	}
	if picks["fast"] != radiancefake.ColdModel {
		t.Fatalf("Fast came to %q", picks["fast"])
	}
	// The only fast model doesn't edit, so Fast names no editor.
	if model, ok := catalogue.Speeds["edit"]["fast"]; ok {
		t.Errorf("Fast edits on %q", model)
	}

	// A default that names a class follows the model Settings choose for it.
	f.DB.Models.SetRoles(models.Roles{ImageQuality: radiancefake.InpaintModel})
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"imageModel":"quality"}`, nil, 200).Body.Close()
	for _, arguments := range []string{`{"prompt":"a pier","dry_run":true}`, `{"prompt":"a pier","dry_run":true,"tier":"quality"}`, `{"prompt":"a pier","dry_run":true,"models":["quality"]}`} {
		if got := runsOn(arguments); got != radiancefake.InpaintModel {
			t.Errorf("%s ran on %q", arguments, got)
		}
	}
	if got := tool()[radiancefake.InpaintModel]; !slices.Equal(got, []string{"quality", "image", "edit", "quality"}) {
		t.Errorf("the default's roles: %v", got)
	}
	// A class's model is Studio's alone to choose.
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"imageModelFast":"quality"}`, nil, 400).Body.Close()

	// The Library's class wins over the card's, for every reader.
	apitest.Request(t, f, "PUT", "/api/library/items/models/fixture", `{"name":"x","data":{"kind":"image","speed":"rapid"}}`, nil, 400).Body.Close()
	record(radiancefake.PoolModel, `{"kind":"image","speed":"fast"}`, 0)
	if speeds, catalogue = app(); speeds[radiancefake.PoolModel] != "fast" || catalogue.Speeds["image"]["fast"] != radiancefake.PoolModel {
		t.Fatalf("a record's class: %v, picks %v", speeds, catalogue.Speeds)
	}
	if got := runsOn(`{"prompt":"a pier","dry_run":true,"tier":"fast"}`); got != radiancefake.PoolModel {
		t.Errorf("fast ran on %q", got)
	}

	// A model turned off is no one's pick, though it still runs when named.
	record(radiancefake.PoolModel, `{"kind":"image","speed":"fast","enabled":false}`, 1)
	if _, catalogue = app(); catalogue.Speeds["image"]["fast"] != radiancefake.ColdModel {
		t.Errorf("Fast came to %q with its first pick off", catalogue.Speeds["image"]["fast"])
	}
	if i := slices.IndexFunc(catalogue.Data, func(m struct {
		ID           string
		Disabled     bool
		Capabilities struct{ Speed string }
	}) bool {
		return m.ID == radiancefake.PoolModel
	}); i < 0 || !catalogue.Data[i].Disabled {
		t.Error("the app doesn't hear a model is off")
	}
	if got := tool(); got[radiancefake.PoolModel] != nil {
		t.Error("the models tool offers a model that is off")
	}
	if got := runsOn(fmt.Sprintf(`{"prompt":"a pier","dry_run":true,"models":[%q]}`, radiancefake.PoolModel)); got != radiancefake.PoolModel {
		t.Errorf("a named model that is off ran on %q", got)
	}
}
