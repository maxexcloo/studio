package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

type toolReply struct {
	IsError bool
	Content []struct{ Type, Text, MimeType string }
}

func TestMCPToolsGenerateUploadReviewAndManage(t *testing.T) {
	fakeFFmpeg(t)
	t.Setenv("STUDIO_TEST_SIGNING", strings.Repeat("test", 8))
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := pluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "chat": chat.Plugin{}, "library": library.Plugin{}, "compare": compare.Plugin{},
			"dream": dream.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"chat": {Enabled: true}, "library": {Enabled: true}, "compare": {Enabled: true},
			"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel}, "image-daily-limit": 1}},
			"taste": {Enabled: true, Settings: map[string]any{"embedding-model": radiancefake.EmbedModel}}})
	token := readJSON[struct{ Token string }](t, request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name string, arguments string) toolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		return readJSON[struct{ Result toolReply }](t, request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	ok := func(name, arguments string, target any) {
		t.Helper()
		reply := call(name, arguments)
		if reply.IsError || len(reply.Content) == 0 {
			t.Fatalf("%s failed: %+v", name, reply)
		}
		if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
			t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
		}
	}

	events := stream(t, f, "")
	var plain struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompt":"a gum tree","models":[%q]}`, radiancefake.ImageModel), &plain)
	done := readJSONBytes[store.Job](t, eventOf(t, events, "job.done").data)
	made, err := f.db.Media(t.Context(), 1, done.ResultIDs[0])
	if err != nil || done.ID != plain.Jobs[0].ID || made.Origin != "chat" {
		t.Fatalf("tool-made media should have the chat origin: %+v %v", made, err)
	}

	var uploaded struct{ Media store.Media }
	ok("upload", fmt.Sprintf(`{"content_base64":%q,"filename":"gum.png"}`, png), &uploaded)
	if uploaded.Media.ID == 0 || uploaded.Media.Kind != "image" {
		t.Fatalf("upload did not add an image: %+v", uploaded)
	}
	if reply := call("upload", `{"content_base64":"bm90IGFuIGltYWdl"}`); !reply.IsError || reply.Content[0].Text != "Upload an image or video" {
		t.Fatalf("a non-image upload was accepted: %+v", reply)
	}

	var queued struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompts":["a gum tree","a wattle"],"models":[%q,"%s"],"count":2,"aspect":"16:9",
		"loras":[{"name":%q,"strength":0.6}],"references":[%d],"seed":5}`,
		radiancefake.ImageModel, radiancefake.ImageModel+"-b", radiancefake.Adapter, uploaded.Media.ID), &queued)
	if reply := call("generate", `{"prompt":"x","models":["a"],"tier":"fast"}`); !reply.IsError {
		t.Fatal("models and a tier together were accepted")
	}
	if len(queued.Jobs) != 4 {
		t.Fatalf("two prompts on two models should queue four jobs: %+v", queued)
	}
	params := requestOf(t, f, queued.Jobs[0].ID)
	if string(params["size"]) != `"1360x768"` || string(params["n"]) != "2" || string(params["seed"]) != "5" ||
		string(params["loras"]) != fmt.Sprintf(`["%s:0.6"]`, radiancefake.Adapter) || string(params["referenceIds"]) != fmt.Sprintf("[%d]", uploaded.Media.ID) {
		t.Fatalf("generate built the wrong request: %s", params)
	}
	var picked struct{ Jobs []struct{ Model string } }
	ok("generate", `{"prompt":"a gum tree","kind":"video","seconds":4}`, &picked)
	if len(picked.Jobs) != 1 || picked.Jobs[0].Model != radiancefake.VideoModel {
		t.Fatalf("generate without a model did not pick the video model: %+v", picked)
	}

	reply := call("review", fmt.Sprintf(`{"ids":[%d]}`, uploaded.Media.ID))
	if reply.IsError || len(reply.Content) != 2 || reply.Content[1].Type != "image" || reply.Content[1].MimeType != "image/webp" {
		t.Fatalf("review did not return the image: %+v", reply)
	}

	var acted []struct{ Media store.Media }
	ok("gallery", fmt.Sprintf(`{"action":"report","ids":[%d],"issue":"Text: garbled"}`, uploaded.Media.ID), &acted)
	if len(acted) != 1 || acted[0].Media.Verdict != "dislike" || acted[0].Media.Review != "reported" {
		t.Fatalf("gallery report: %+v", acted)
	}
	var found struct{ Items []struct{ Media store.Media } }
	ok("search", `{"verdict":"dislike"}`, &found)
	if len(found.Items) != 1 || found.Items[0].Media.ID != uploaded.Media.ID {
		t.Fatalf("search by verdict: %+v", found)
	}

	var listed struct{ Jobs []store.Job }
	ok("queue", `{"action":"list","status":["queued","running","done","failed"]}`, &listed)
	if len(listed.Jobs) < 5 {
		t.Fatalf("queue list: %+v", listed)
	}
	var comparison struct{ JobIDs []int64 }
	ok("compare", fmt.Sprintf(`{"action":"run","prompt":"a gum tree","vary":{"axis":"seed","values":[1,2,3],"base":{"kind":"image","model":%q}}}`,
		radiancefake.ImageModel), &comparison)
	if len(comparison.JobIDs) != 3 {
		t.Fatalf("compare run: %+v", comparison)
	}
	var state map[string]any
	ok("dream", `{"action":"status"}`, &state)
	var project struct {
		ID          int64
		Priority    int
		LocalTaste  bool
		Constraints struct {
			Aspects []string
			Ranges  map[string]struct{ Min, Max float64 }
		}
	}
	ok("dream_project", `{"action":"create","name":"Coast","enabled":true,"priority":3,"localTaste":true,
		"brief":{"description":"Quiet beaches"},"constraints":{"aspects":["landscape"],"ranges":{"steps":{"min":8,"max":20}}}}`, &project)
	if project.ID == 0 || project.Priority != 3 || !project.LocalTaste || len(project.Constraints.Aspects) != 1 ||
		project.Constraints.Ranges["steps"].Max != 20 {
		t.Fatalf("dream_project dropped the project's limits: %+v", project)
	}
	var explained map[string]any
	ok("taste", `{"action":"explain"}`, &explained)
	var person map[string]any
	ok("people", fmt.Sprintf(`{"action":"save","id":"ann","name":"Ann","description":"red hair","references":[%d]}`, uploaded.Media.ID), &person)
	var ratings []struct{ Name string }
	ok("loras", `{"action":"rate","name":"soft","rating":"like"}`, &ratings)
	if len(ratings) != 1 || ratings[0].Name != "soft" {
		t.Fatalf("LoRA rating: %+v", ratings)
	}
	if reply := call("library_edit", `{"action":"save","kind":"styles","id":"animate:mist","name":"Mist","data":{"kind":"animate","instruction":"Mist rolls in."}}`); reply.IsError {
		t.Fatalf("an administrator could not edit Library: %+v", reply)
	}
}

func readJSONBytes[T any](t *testing.T, data []byte) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	return value
}
