package mcp_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// MCP's reach: URL-only clients, the upload page, links and estimates, repeated and large generate
// calls, the queue's order, paged search, comparisons of existing images and group edits.
func TestMCPToolsReachEveryFeature(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "compare": compare.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "compare": {Enabled: true}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Grok"}`, nil, 201)).Token
	headers := map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string, target any) {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		if reply.IsError || len(reply.Content) == 0 {
			t.Fatalf("%s failed: %+v", name, reply)
		}
		if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
			t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
		}
	}

	var link struct{ URL, Upload string }
	call("upload_link", `{}`, &link)
	page := apitest.Request(t, f, "GET", strings.TrimPrefix(link.URL, f.URL), "", nil, 200)
	html, _ := io.ReadAll(page.Body)
	page.Body.Close()
	if !strings.Contains(string(html), `<form method="post" enctype="multipart/form-data">`) || strings.Contains(string(html), "<script") {
		t.Fatalf("the upload link opened %s", html)
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, _ := form.CreateFormFile("file", "gum.png")
	if _, err := io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG))); err != nil {
		t.Fatal(err)
	}
	form.Close()
	apitest.Request(t, f, "POST", strings.TrimPrefix(link.URL, f.URL), body.String(), map[string]string{"Content-Type": form.FormDataContentType()}, 201).Body.Close()
	spent := apitest.Request(t, f, "GET", strings.TrimPrefix(link.URL, f.URL), "", nil, 404)
	html, _ = io.ReadAll(spent.Body)
	spent.Body.Close()
	if !strings.Contains(string(html), "Ask the chat for a new one") {
		t.Fatalf("a used upload link opened %s", html)
	}
	uploaded := apitest.ReadJSON[apitest.Pages[items.Media]](t, apitest.Request(t, f, "GET", "/api/media?origin=upload", "", nil, 200))
	if len(uploaded.Items) != 1 || uploaded.Items[0].Title != "gum.png" {
		t.Fatalf("the upload page's file: %+v", uploaded.Items)
	}
	var taken struct{ ID int64 }
	call("upload_link", fmt.Sprintf(`{"upload":%q}`, link.Upload), &taken)
	if taken.ID != uploaded.Items[0].ID {
		t.Fatalf("the link's upload is item %d, want %d", taken.ID, uploaded.Items[0].ID)
	}

	apitest.Request(t, f, "PUT", "/api/queue", `{"paused":true}`, nil, 200).Body.Close()
	type queued struct {
		Jobs []struct {
			ID    int64
			Model string
		}
		Gallery string
	}
	generate := fmt.Sprintf(`{"prompt":"a gum tree","models":[%q],"count":%d,"title":"Gum Trees"}`, radiancefake.ImageModel, settings.MaxImageCount+2)
	var first, again queued
	call("generate", generate, &first)
	call("generate", generate, &again)
	if len(first.Jobs) != 2 || first.Gallery != f.URL+"/images" || fmt.Sprint(again) != fmt.Sprint(first) {
		t.Fatalf("two more than a job makes should queue as two jobs once: %+v then %+v", first, again)
	}
	if n := string(apitest.RequestOf(t, f, first.Jobs[0].ID)["n"]) + string(apitest.RequestOf(t, f, first.Jobs[1].ID)["n"]); n != fmt.Sprintf("%d2", settings.MaxImageCount) {
		t.Fatalf("the jobs make %s images", n)
	}
	var listed struct {
		Waiting []struct {
			Position int
			ID       int64
		}
	}
	call("queue", `{}`, &listed)
	if len(listed.Waiting) != 2 || listed.Waiting[0].Position != 1 || listed.Waiting[0].ID != first.Jobs[0].ID {
		t.Fatalf("queue order: %+v", listed.Waiting)
	}

	ids := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "A pebble", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "image", Prompt: "A pebble", Params: "{}", Width: 64, Height: 64, Created: 2000}})
	var found struct {
		Items []struct {
			Media items.Media
			App   string
		}
		NextCursor string
	}
	call("search", `{"query":"pebble","limit":1}`, &found)
	if len(found.Items) != 1 || found.Items[0].Media.ID != ids[1] || found.Items[0].App != fmt.Sprintf("%s/images/%d", f.URL, ids[1]) || found.NextCursor == "" {
		t.Fatalf("first page: %+v", found)
	}
	cursor := found.NextCursor
	found.NextCursor = ""
	call("search", fmt.Sprintf(`{"query":"pebble","limit":1,"cursor":%q}`, cursor), &found)
	if len(found.Items) != 1 || found.Items[0].Media.ID != ids[0] || found.NextCursor != "" {
		t.Fatalf("second page: %+v", found)
	}
	var compared struct{ ID int64 }
	call("variants", fmt.Sprintf(`{"action":"run","media":[%d,%d]}`, ids[0], ids[1]), &compared)
	if compared.ID == 0 {
		t.Fatal("variants did not compare the gallery images")
	}
	// A list takes the nextCursor it returns: nothing is older than the first comparison.
	var older struct{ Comparisons []struct{ ID int64 } }
	call("comparisons", fmt.Sprintf(`{"action":"list","cursor":"%d"}`, compared.ID), &older)
	if len(older.Comparisons) != 0 {
		t.Fatalf("a list past its last comparison returned %+v", older.Comparisons)
	}

	var admin accounts.AdminState
	call("accounts", `{"action":"save_group","group":{"name":"Friends","allModels":true,"features":{"dream":true}}}`, &admin)
	if !slices.ContainsFunc(admin.Groups, func(g accounts.Group) bool { return g.Name == "Friends" && g.Features["dream"] }) {
		t.Fatalf("save_group: %+v", admin.Groups)
	}
}
