package mcp_test

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestMCPToolsGenerateUploadReviewAndManage(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.UseInDream(t, apitest.PluginStudio(t, upstream.URL,
		map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "chat": chat.Plugin{}, "library": library.Plugin{}, "compare": compare.Plugin{},
			"dream": dream.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
			"chat": {Enabled: true}, "compare": {Enabled: true},
			"dream": {Enabled: true, Settings: map[string]any{"daily-limit-images": 1}},
			"taste": {Enabled: true}}), radiancefake.ImageModel)
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25",
		"X-Studio-Conversation-Id": "lc1", "X-Studio-Turn-Id": "m1"}
	call := func(name string, arguments string) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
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

	initialize := func() string {
		t.Helper()
		return apitest.ReadJSON[struct{ Result struct{ Instructions string } }](t, apitest.Request(t, f, "POST", "/mcp",
			`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"librechat","title":"LibreChat","version":"1"}}}`,
			headers, 200)).Result.Instructions
	}
	initialize()
	events := apitest.Stream(t, f, "")
	// The account's default Enhance is for prompts typed in Studio, not ones an agent wrote.
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"enhance":"improve:tidy"}`, nil, 200).Body.Close()
	var plain struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompt":"a gum tree","models":[%q]}`, radiancefake.ImageModel), &plain)
	if queued, err := f.DB.Jobs.JobRequest(t.Context(), 1, plain.Jobs[0].ID); err != nil || queued.Enhance != "" {
		t.Fatalf("an MCP prompt should skip the default Enhance: %q %v", queued.Enhance, err)
	}
	done := apitest.ReadJSONBytes[jobs.Job](t, apitest.EventOf(t, events, "job.done").Data)
	made, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
	if err != nil || done.ID != plain.Jobs[0].ID || made.Origin != "mcp" || made.OriginDetail != "LibreChat" ||
		made.OriginRef != "lc1" || apitest.SetName(t, f, made.SetID) != "mcp:lc1:m1" {
		t.Fatalf("tool-made media should have the MCP origin: %+v %v", made, err)
	}

	if n := string(apitest.RequestOf(t, f, plain.Jobs[0].ID)["n"]); n != "1" {
		t.Fatalf("a generate without a count should ask Radiance for one image, not its default: n=%q", n)
	}
	// Without a size or aspect an image runs at the model's default size.
	if size, sized := apitest.RequestOf(t, f, plain.Jobs[0].ID)["size"]; sized {
		t.Fatalf("a generate without a size should keep the model's default size: size=%s", size)
	}
	var detailed struct {
		Jobs []struct {
			ID    int64
			Model string
		}
	}
	// A named model, here by the name people see, wins over a tier.
	ok("generate", `{"prompt":"a gum tree","models":["Fixture Image"],"tier":"fast"}`, &detailed)
	if detailed.Jobs[0].Model != radiancefake.ImageModel {
		t.Fatalf("a named model with a tier ran on %s", detailed.Jobs[0].Model)
	}

	// A mask changes only the reference's background, and a video's references take the roles named.
	var masked, framed struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompt":"a red gum tree","models":[%q],"references":[%d],"mask":"background"}`, radiancefake.InpaintModel, made.ID), &masked)
	if mask := string(apitest.RequestOf(t, f, masked.Jobs[0].ID)["mask"]); !strings.HasPrefix(mask, `"data:image/png;base64,`) {
		t.Fatalf("a masked generate queued the mask %.40s", mask)
	}
	ok("generate", fmt.Sprintf(`{"prompt":"a gum tree","kind":"video","models":[%q],"references":[%d,%[2]d],"roles":["start","end"]}`, radiancefake.FramesVideoModel, made.ID), &framed)
	if job, err := f.DB.Jobs.Job(t.Context(), 1, framed.Jobs[0].ID); err != nil || len(job.References) != 2 || job.References[1].Role != "end" {
		t.Fatalf("a video's last frame: %+v %v", job.References, err)
	}
	clip, err := f.Files.Ingest(t.Context(), "clip", media.Input{Record: items.Media{AccountID: 1, Kind: "video", MIME: "video/mp4",
		Width: 32, Height: 18, Duration: 1}, Body: io.NopCloser(strings.NewReader("clip"))})
	if err != nil {
		t.Fatal(err)
	}
	ok("generate", fmt.Sprintf(`{"prompt":"a gum tree","kind":"video","models":[%q],"references":[%d],"roles":["video"],"muted":[%[2]d]}`, radiancefake.FramesVideoModel, clip.ID), &framed)
	if job, err := f.DB.Jobs.Job(t.Context(), 1, framed.Jobs[0].ID); err != nil || len(job.References) != 1 || !job.References[0].Muted {
		t.Fatalf("a muted clip: %+v %v", job.References, err)
	}
	var upscaled struct{ Jobs []struct{ ID int64 } }
	ok("upscale", fmt.Sprintf(`{"id":%d,"scale":4}`, made.ID), &upscaled)
	if len(upscaled.Jobs) != 1 || string(apitest.RequestOf(t, f, upscaled.Jobs[0].ID)["scale"]) != "4" {
		t.Fatalf("upscale queued the wrong job: %+v", upscaled)
	}
	if reply := call("upscale", fmt.Sprintf(`{"id":%d,"scale":3}`, made.ID)); !reply.IsError {
		t.Fatal("upscale accepted a scale the model does not offer")
	}
	if reply := call("upscale", fmt.Sprintf(`{"id":%d,"strength":0.65}`, made.ID)); !reply.IsError {
		t.Fatal("upscale accepted a strength on a model that takes none")
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"upscaleEngine":"`+radiancefake.VideoRestorationModel+`","upscaleStrength":0.8}`, nil, 200).Body.Close()
	for given, want := range map[string]string{"": "0.8", `,"strength":0.65`: "0.65"} {
		ok("upscale", fmt.Sprintf(`{"id":%d%s}`, made.ID, given), &upscaled)
		if got := string(apitest.RequestOf(t, f, upscaled.Jobs[0].ID)["strength"]); got != want {
			t.Fatalf("upscale with %q queued strength %q, want %s", given, got, want)
		}
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"upscaleEngine":null,"upscaleStrength":null}`, nil, 200).Body.Close()
	// A video keeps only a scheduler its model's card lists.
	for scheduler, want := range map[string]string{"beta_57": `"beta_57"`, "karras": ""} {
		ok("generate", fmt.Sprintf(`{"prompt":"a gum tree","kind":"video","models":[%q],"scheduler":%q}`, radiancefake.VideoModel, scheduler), &framed)
		if got := string(apitest.RequestOf(t, f, framed.Jobs[0].ID)["scheduler"]); got != want {
			t.Fatalf("scheduler %s queued %q", scheduler, got)
		}
	}

	var uploaded struct{ Media items.Media }
	ok("upload", fmt.Sprintf(`{"content_base64":%q,"filename":"gum.png"}`, apitest.PNG), &uploaded)
	if uploaded.Media.ID == 0 || uploaded.Media.Kind != "image" {
		t.Fatalf("upload did not add an image: %+v", uploaded)
	}
	if reply := call("upload", `{"content_base64":"bm90IGFuIGltYWdl"}`); !reply.IsError || reply.Content[0].Text != "Upload an image or video" {
		t.Fatalf("a non-image upload was accepted: %+v", reply)
	}

	var queued struct{ Jobs []struct{ ID, GroupID int64 } }
	ok("generate", fmt.Sprintf(`{"prompts":["a gum tree","a wattle"],"models":[%q,%q],"count":2,"aspect":"16:9",
		"loras":[{"name":%q,"strength":0.6}],"references":[%d],"seed":5}`,
		radiancefake.ImageModel, radiancefake.PoolModel, radiancefake.Adapter, uploaded.Media.ID), &queued)
	if reply := call("generate", fmt.Sprintf(`{"prompts":["a lighthouse"],"models":[%q],"loras":[{"name":"no-such-lora"}]}`, radiancefake.ImageModel)); !reply.IsError || !strings.Contains(reply.Content[0].Text, "no-such-lora") {
		t.Fatalf("generate queued a LoRA the model doesn't have: %+v", reply)
	}
	if reply := call("generate", `{"prompt":"x","tier":"rapid"}`); !reply.IsError {
		t.Fatal("an unknown tier was accepted")
	}
	if len(queued.Jobs) != 4 || queued.Jobs[3].GroupID != queued.Jobs[0].GroupID {
		t.Fatalf("two prompts on two models should queue four jobs as one run: %+v", queued)
	}
	params := apitest.RequestOf(t, f, queued.Jobs[0].ID)
	if string(params["size"]) != `"1360x768"` || string(params["n"]) != "2" || string(params["seed"]) != "5" ||
		string(params["loras"]) != fmt.Sprintf(`["%s:0.6"]`, radiancefake.Adapter) ||
		!slices.Equal(apitest.ReferencesOf(t, f, queued.Jobs[0].ID), []provenance.Reference{{ID: uploaded.Media.ID, Role: "reference"}}) {
		t.Fatalf("generate built the wrong request: %s", params)
	}
	// A LoRA named without a strength runs at its Library record's.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'loras',?,?,'','{"strength":0.7}',0,1)`, radiancefake.Adapter, radiancefake.Adapter)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ok("generate", fmt.Sprintf(`{"prompt":"a banksia","models":[%q],"loras":[{"name":%q}],"upscale":4}`, radiancefake.ImageModel, radiancefake.Adapter), &queued)
	if loras := string(apitest.RequestOf(t, f, queued.Jobs[0].ID)["loras"]); loras != fmt.Sprintf(`["%s:0.7"]`, radiancefake.Adapter) {
		t.Fatalf("a LoRA without a strength ran at %s", loras)
	}
	if job, err := f.DB.Jobs.JobRequest(t.Context(), 1, queued.Jobs[0].ID); err != nil || job.UpscaleAfter == nil || job.UpscaleAfter.Size != "4x" {
		t.Fatalf("generate dropped its upscale: %+v, %v", job.UpscaleAfter, err)
	}
	var picked struct{ Jobs []struct{ Model string } }
	ok("generate", `{"prompt":"a gum tree","kind":"video","seconds":4}`, &picked)
	// Either fixture video model may win: a loaded one goes first, and earlier steps may load either.
	if len(picked.Jobs) != 1 || picked.Jobs[0].Model != radiancefake.VideoModel && picked.Jobs[0].Model != radiancefake.FramesVideoModel {
		t.Fatalf("generate without a model did not pick a video model: %+v", picked)
	}
	var speech []struct {
		ID           string
		Voices       []string
		Capabilities struct{ BuiltInVoices []string }
	}
	ok("models", `{"kind":"audio"}`, &speech)
	if i := slices.IndexFunc(speech, func(m struct {
		ID           string
		Voices       []string
		Capabilities struct{ BuiltInVoices []string }
	}) bool {
		return m.ID == radiancefake.SpeechModel
	}); i < 0 || !slices.Equal(speech[i].Voices, radiancefake.Voices) || !slices.Equal(speech[i].Capabilities.BuiltInVoices, radiancefake.BuiltInVoices) {
		t.Fatalf("models left out the speech model's voices: %+v", speech)
	}
	var sung struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompt":"la la la","kind":"audio","models":[%q],"seconds":30,"settings":{"instructions":"folk"}}`, radiancefake.MusicModel), &sung)
	if job, err := f.DB.Jobs.JobRequest(t.Context(), 1, sung.Jobs[0].ID); err != nil || job.Kind != "audio" || !strings.Contains(string(job.Request), `"instructions":"folk"`) {
		t.Fatalf("generate did not queue the song with its style: %+v, %v", job, err)
	}
	// A song goes only to a video model whose card takes one.
	song, err := f.Files.Ingest(t.Context(), "song", media.Input{Record: items.Media{AccountID: 1, Kind: "audio", MIME: "audio/mpeg",
		Duration: 1, Prompt: "song"}, Body: io.NopCloser(strings.NewReader("song fixture"))})
	if err != nil {
		t.Fatal(err)
	}
	if reply := call("generate", fmt.Sprintf(`{"prompt":"a gum tree","kind":"video","models":[%q],"song":%d}`, radiancefake.VideoModel, song.ID)); !reply.IsError {
		t.Fatalf("a song went to a model that takes none: %+v", reply)
	}
	// Speech clones a clip's voice: one Studio made has its own words, any other those given.
	var cloned struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompt":"hello","kind":"audio","models":[%q],"references":[%d,%[2]d],"transcripts":["","la la"]}`, radiancefake.SpeechModel, song.ID), &cloned)
	if got := string(apitest.RequestOf(t, f, cloned.Jobs[0].ID)["references"]); got != `[{"text":"song"},{"text":"la la"}]` {
		t.Fatalf("generate queued the voices as %s", got)
	}
	// A saved voice is cloned by its name, ahead of the clips the call names, and renamed without losing its words.
	ok("voices", fmt.Sprintf(`{"action":"save","name":"Mara","id":%d,"transcript":"tra la"}`, song.ID), &struct{}{})
	ok("voices", `{"action":"save","name":"Mara","new_name":"Ann"}`, &struct{}{})
	ok("generate", fmt.Sprintf(`{"prompt":"hello","models":[%q],"voices":["ann"],"references":[%d]}`, radiancefake.SpeechModel, song.ID), &cloned)
	if got := string(apitest.RequestOf(t, f, cloned.Jobs[0].ID)["references"]); got != `[{"text":"tra la"},{"text":"song"}]` {
		t.Fatalf("generate queued the saved voice as %s", got)
	}
	for _, args := range []string{
		`{"prompt":"hello","kind":"image","voices":["Ann"]}`,
		fmt.Sprintf(`{"prompt":"hello","models":[%q],"voices":["Mara"]}`, radiancefake.SpeechModel),
		fmt.Sprintf(`{"prompt":"hello","kind":"audio","models":[%q],"references":[%d]}`, radiancefake.MusicModel, song.ID),
		fmt.Sprintf(`{"prompt":"hello","kind":"audio","models":[%q],"references":[%d],"transcripts":["a","b"]}`, radiancefake.SpeechModel, song.ID),
		fmt.Sprintf(`{"prompt":"a gum tree","kind":"video","models":[%q],"references":[%d],"transcripts":["a"]}`, radiancefake.FramesVideoModel, made.ID),
	} {
		if reply := call("generate", args); !reply.IsError {
			t.Fatalf("generate took %s: %+v", args, reply)
		}
	}
	var scored struct{ Jobs []struct{ ID int64 } }
	ok("generate", fmt.Sprintf(`{"prompt":"a gum tree","kind":"video","models":[%q],"song":%d}`, radiancefake.FramesVideoModel, song.ID), &scored)
	if len(scored.Jobs) != 1 || !slices.Equal(apitest.ReferencesOf(t, f, scored.Jobs[0].ID), []provenance.Reference{{ID: song.ID, Role: "song"}}) {
		t.Fatalf("the song was not queued as the video's soundtrack: %+v", scored)
	}

	reply := call("review", fmt.Sprintf(`{"ids":[%d]}`, uploaded.Media.ID))
	if reply.IsError || len(reply.Content) != 2 || reply.Content[1].Type != "image" || reply.Content[1].MimeType != "image/webp" {
		t.Fatalf("review did not return the image: %+v", reply)
	}

	// An action answers in brief with what it changed, not the whole item.
	var acted []struct{ Media map[string]any }
	ok("gallery", fmt.Sprintf(`{"action":"report","ids":[%d],"issue":"Text: garbled"}`, uploaded.Media.ID), &acted)
	if len(acted) != 1 || acted[0].Media["issue"] != "Text: garbled" || acted[0].Media["mime"] != nil {
		t.Fatalf("gallery report: %+v", acted)
	}
	var found struct{ Items []struct{ Media items.Media } }
	ok("gallery", fmt.Sprintf(`{"action":"dislike","ids":[%d]}`, uploaded.Media.ID), &acted)
	ok("search", `{"verdict":"disliked","origins":["upload"]}`, &found)
	if len(found.Items) != 1 || found.Items[0].Media.ID != uploaded.Media.ID {
		t.Fatalf("search by verdict: %+v", found)
	}
	ok("gallery", fmt.Sprintf(`{"action":"like","ids":[%d]}`, uploaded.Media.ID), &acted)
	ok("gallery", fmt.Sprintf(`{"action":"dislike","ids":[%d]}`, uploaded.Media.ID), &acted)
	ok("gallery", fmt.Sprintf(`{"action":"undo_rating","ids":[%d]}`, uploaded.Media.ID), &acted)
	if item, err := f.DB.Items.Media(t.Context(), 1, uploaded.Media.ID); err != nil || item.Verdict != "star" {
		t.Fatalf("undo_rating didn't put the like back: %+v, %v", item.Verdict, err)
	}
	ok("gallery", fmt.Sprintf(`{"action":"dislike","ids":[%d]}`, uploaded.Media.ID), &acted)

	var listed struct {
		Jobs     []jobs.Job
		Services []struct{ ID, State string }
	}
	ok("queue", `{"status":["queued","running","done","failed"]}`, &listed)
	if len(listed.Services) != 4 || listed.Services[0].ID != "images" || listed.Services[0].State != "ready" {
		t.Fatalf("queue left out the Status button's services: %+v", listed.Services)
	}
	if len(listed.Jobs) < 5 {
		t.Fatalf("queue list: %+v", listed)
	}
	var one struct{ Job jobs.Job }
	ok("queue", fmt.Sprintf(`{"id":%d}`, listed.Jobs[0].ID), &one)
	if one.Job.ID != listed.Jobs[0].ID {
		t.Fatalf("queue should read one job by its ID: %+v", one)
	}
	var comparison struct {
		ID     int64
		JobIDs []int64
	}
	ok("variants", fmt.Sprintf(`{"action":"run","prompt":"a gum tree","vary":{"axis":"seed","values":[1,2,3],"base":{"kind":"image","model":%q}}}`,
		radiancefake.ImageModel), &comparison)
	if len(comparison.JobIDs) != 3 {
		t.Fatalf("compare run: %+v", comparison)
	}
	// A comparison is managed as its page does.
	ok("variants", fmt.Sprintf(`{"action":"rename","id":%d,"title":"Seeds"}`, comparison.ID), &map[string]any{})
	ok("variants", fmt.Sprintf(`{"action":"archive","id":%d}`, comparison.ID), &map[string]any{})
	if reply := call("variants", fmt.Sprintf(`{"action":"rename","id":%d,"title":"Archived"}`, comparison.ID)); !reply.IsError {
		t.Fatal("an archived comparison should refuse a rename")
	}
	ok("variants", fmt.Sprintf(`{"action":"restore","id":%d}`, comparison.ID), &map[string]any{})
	var compared struct{ Title string }
	ok("comparisons", fmt.Sprintf(`{"action":"get","id":%d}`, comparison.ID), &compared)
	if compared.Title != "Seeds" {
		t.Fatalf("rename and restore: %+v", compared)
	}
	var added struct{ JobIDs []int64 }
	ok("variants", fmt.Sprintf(`{"action":"add","id":%d,"variants":[{"kind":"image","model":%q,"settings":{"seed":4}}]}`, comparison.ID, radiancefake.ImageModel), &added)
	if len(added.JobIDs) != 1 {
		t.Fatalf("add should queue one variant: %+v", added)
	}
	var allocation struct{ ImageLimit *int }
	ok("judge_dream", `{"action":"allocation","allocation":{"imageLimit":3}}`, &allocation)
	if allocation.ImageLimit == nil || *allocation.ImageLimit != 3 {
		t.Fatalf("judge_dream allocation: %+v", allocation)
	}
	ok("judge_dream", `{"action":"withdraw_failed"}`, &map[string]any{})
	var state map[string]any
	ok("dream", `{"action":"status"}`, &state)
	var project struct {
		ID          int64
		Favoured    bool
		LocalTaste  bool
		Constraints struct {
			Aspects []string
			Ranges  map[string]struct{ Min, Max float64 }
		}
	}
	ok("edit_project", `{"action":"create","name":"Coast","enabled":true,"favoured":true,"localTaste":true,
		"brief":{"description":"Quiet beaches"},"constraints":{"aspects":["landscape"],"ranges":{"steps":{"min":8,"max":20}}}}`, &project)
	if project.ID == 0 || !project.Favoured || !project.LocalTaste || len(project.Constraints.Aspects) != 1 ||
		project.Constraints.Ranges["steps"].Max != 20 {
		t.Fatalf("edit_project dropped the project's limits: %+v", project)
	}
	// An update changes only what it passes.
	var renamed struct {
		Name     string
		Enabled  bool
		Favoured bool
		Brief    struct{ Description string }
	}
	ok("edit_project", fmt.Sprintf(`{"action":"update","id":%d,"version":1,"name":"Shore"}`, project.ID), &renamed)
	if renamed.Name != "Shore" || !renamed.Enabled || !renamed.Favoured || renamed.Brief.Description != "Quiet beaches" {
		t.Fatalf("edit_project's update replaced the project: %+v", renamed)
	}
	var twin struct{ Close struct{ ID int64 } }
	ok("edit_project", `{"action":"create","name":"Shore Again","brief":{"description":"Quiet beaches"}}`, &twin)
	if twin.Close.ID != project.ID {
		t.Fatalf("edit_project's create didn't name the project most like it: %+v", twin)
	}
	var edited map[string]any
	ok("edit_taste", `{"likes":{"text":"Soft coastal light","refs":[]},"dislikes":{"text":"","refs":[{"kind":"words","id":"neon","never":true},{"kind":"words","id":"chrome","never":true},{"kind":"shapes","id":"portrait","never":true}]},"areas":["chats","dream","suggestions"]}`, &edited)
	if instructions := initialize(); strings.Contains(instructions, "What they like:") ||
		!strings.Contains(instructions, "Never include these or anything equivalent, not even negated: neon") {
		t.Fatalf("MCP instructions should include Always and Never rules only, not soft taste: %s", instructions)
	}
	// Prompts naming what their taste never includes are refused, naming every word at once; leaving
	// them out is fine. Non-word Never rules (shapes, models, LoRAs, etc.) are enforced too.
	if reply := call("generate", `{"prompts":["a street of neon signs","a chrome car"]}`); !reply.IsError || !strings.Contains(reply.Content[0].Text, `never includes "neon", "chrome"`) {
		t.Fatalf("generate ran a prompt their taste never includes: %+v", reply)
	}
	// So are a comparison's, wherever it gives them.
	for _, given := range []string{`"prompt":"a neon street","matrix":{"models":["a","b"]}`, `"matrix":{"prompts":["a neon street"],"models":["a","b"]}`,
		`"variants":[{"kind":"image","model":"a","settings":{"prompt":"a neon street"}}]`, `"vary":{"axis":"prompt","values":["a street","a neon street"],"base":{"kind":"image","model":"a"}}`} {
		if reply := call("variants", `{"action":"run",`+given+`}`); !reply.IsError || !strings.Contains(reply.Content[0].Text, `never includes "neon"`) {
			t.Fatalf("a comparison ran a prompt their taste never includes, %s: %+v", given, reply)
		}
	}
	if reply := call("generate", `{"prompt":"a street without neon","aspect":"2:3","dry_run":true}`); !reply.IsError || !strings.Contains(reply.Content[0].Text, `never uses shape "portrait"`) {
		t.Fatalf("generate ran a shape their taste never uses: %+v", reply)
	}
	if reply := call("generate", `{"prompt":"a street without neon","dry_run":true}`); reply.IsError {
		t.Fatalf("generate refused a prompt that leaves the word out: %+v", reply)
	}
	// A prompt lacking what their taste always includes is refused, naming it, until it has it.
	// An administrator works on another account's taste and Dream, as Administration › Users does.
	other, err := f.DB.Accounts.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	ok("edit_taste", fmt.Sprintf(`{"account":%d,"likes":{"text":"coastlines","refs":[]}}`, other.ID), &edited)
	var theirs struct {
		Preferences struct{ Likes struct{ Text string } }
	}
	ok("taste", fmt.Sprintf(`{"account":%d}`, other.ID), &theirs)
	if theirs.Preferences.Likes.Text != "coastlines" {
		t.Fatalf("another account's taste: %+v", theirs)
	}
	ok("reset_taste", fmt.Sprintf(`{"account":%d}`, other.ID), &struct{}{})
	ok("judge_dream", fmt.Sprintf(`{"action":"resume","account":%d}`, other.ID), &struct{}{})
	ok("edit_taste", `{"likes":{"text":"Soft coastal light","refs":[{"kind":"words","id":"film grain","always":true}]}}`, &edited)
	if instructions := initialize(); !strings.Contains(instructions, "Always include these, worded to suit the prompt: film grain") {
		t.Fatalf("the instructions lack what the user always includes: %s", instructions)
	}
	if reply := call("generate", `{"prompt":"a quiet street"}`); !reply.IsError || !strings.Contains(reply.Content[0].Text, `always includes "film grain"`) {
		t.Fatalf("generate ran a prompt lacking what their taste always includes: %+v", reply)
	}
	if reply := call("generate", `{"prompt":"a quiet street, film grain","dry_run":true}`); reply.IsError {
		t.Fatalf("generate refused a prompt with the word: %+v", reply)
	}
	// A request that goes against one says so, which spares no word they never want.
	if reply := call("generate", `{"prompt":"a quiet street","set_aside":["Film Grain"],"dry_run":true}`); reply.IsError {
		t.Fatalf("generate refused a prompt whose request goes against the word: %+v", reply)
	}
	ok("edit_taste", `{"likes":{"text":"Soft coastal light","refs":[]}}`, &edited)
	var discards struct{ Items []any }
	ok("dream", `{"action":"discards"}`, &discards)
	if reply := call("judge_dream", `{"action":"undo","proposal":999}`); !reply.IsError {
		t.Fatal("judge_dream undid a suggestion that doesn't exist")
	}
	var chatMade struct{ Items []struct{ Media items.Media } }
	ok("search", `{"origins":["mcp"]}`, &chatMade)
	// An upload has no model, and a brief item no caption.
	if len(chatMade.Items) == 0 || slices.ContainsFunc(chatMade.Items, func(i struct{ Media items.Media }) bool { return i.Media.Model == "" || i.Media.MIME != "" }) {
		t.Fatalf("search by origin: %+v", chatMade)
	}
	var runs, none struct{ Items []struct{ ID int64 } }
	ok("search", `{"sets":true,"origins":["mcp"]}`, &runs)
	ok("search", `{"sets":true,"query":"no such words anywhere"}`, &none)
	if len(runs.Items) == 0 || len(none.Items) != 0 {
		t.Fatalf("search for sets ignored its filter: %+v, %+v", runs, none)
	}
	var filtered struct{ Items []any }
	ok("search", `{"loras":["soft"],"tags":["beach"],"aspects":["square"],"sizes":["up-to-1k"],"comparison":"standalone","originals":true,"sort":"shuffle","seed":"a"}`, &filtered)
	if reply := call("search", `{"sizes":["huge"]}`); !reply.IsError {
		t.Fatal("search accepted an unknown size")
	}
	if reply := call("dream_variations", `{"card":999,"count":2}`); !reply.IsError {
		t.Fatal("dream_variations varied a card that doesn't exist")
	}
	var maintenance struct {
		Unfinished *int
		Health     struct{ Radiance struct{ Reachable bool } }
	}
	ok("maintenance", `{}`, &maintenance)
	if maintenance.Unfinished == nil || !maintenance.Health.Radiance.Reachable {
		t.Fatalf("maintenance status left out Radiance's health: %+v", maintenance)
	}
	var connections struct {
		Health struct{ Data []struct{ Healthy bool } }
	}
	ok("maintenance", `{"action":"connections"}`, &connections)
	if len(connections.Health.Data) == 0 || !connections.Health.Data[0].Healthy {
		t.Fatal("maintenance connections listed none")
	}
	var mine struct{ Stats map[string]any }
	ok("preferences", `{}`, &mine)
	if mine.Stats == nil {
		t.Fatal("preferences left out the account's stats")
	}
	var settings struct {
		Work    struct{ VideoSeconds int }
		Version int64
	}
	ok("settings", `{}`, &settings)
	read := settings.Version
	ok("set_settings", fmt.Sprintf(`{"videoSeconds":8,"version":%d}`, read), &settings)
	for _, arguments := range []string{`{"videoSeconds":5}`, fmt.Sprintf(`{"videoSeconds":5,"version":%d}`, read)} {
		if reply := call("set_settings", arguments); !reply.IsError {
			t.Fatalf("set_settings saved %s over a newer version", arguments)
		}
	}
	ok("settings", `{}`, &settings)
	if maintenance.Unfinished == nil || settings.Work.VideoSeconds != 8 || settings.Version != read+1 {
		t.Fatalf("admin maintenance and settings: %+v %+v", maintenance, settings)
	}
	var explained struct {
		Preferences struct {
			Likes    struct{ Text string }
			Dislikes struct{ Refs []struct{ Never bool } }
		}
	}
	ok("taste", `{}`, &explained)
	if explained.Preferences.Likes.Text != "Soft coastal light" || len(explained.Preferences.Dislikes.Refs) != 3 || !explained.Preferences.Dislikes.Refs[0].Never {
		t.Fatalf("edit_taste did not change the user's taste: %+v", explained)
	}
	var note struct{ ID int64 }
	ok("edit_taste", `{"note":{"action":"add","text":"No text in images"}}`, &note)
	var notes []struct{ Text string }
	ok("edit_taste", `{"note":{"action":"list"}}`, &notes)
	if len(notes) != 1 || notes[0].Text != "No text in images" {
		t.Fatalf("edit_taste did not keep the note: %+v", notes)
	}
	ok("edit_taste", fmt.Sprintf(`{"note":{"action":"edit","id":%d,"text":"No words in images"}}`, note.ID), &note)
	ok("edit_taste", `{"note":{"action":"list"}}`, &notes)
	if len(notes) != 1 || notes[0].Text != "No words in images" {
		t.Fatalf("edit_taste did not edit the note: %+v", notes)
	}
	ok("edit_taste", fmt.Sprintf(`{"note":{"action":"delete","id":%d}}`, note.ID), &map[string]any{})
	for arguments, refusal := range map[string]string{
		`{"prompt":"waves","loras":[{"name":"soft","strength":3}]}`: "Use a strength from -2 to 2 for soft",
	} {
		if reply := call("generate", arguments); !reply.IsError || !strings.Contains(reply.Content[0].Text, refusal) {
			t.Fatalf("generate %s: %+v", arguments, reply)
		}
	}
	var archive struct{ Archive string }
	ok("result", fmt.Sprintf(`{"action":"export","ids":[%d]}`, uploaded.Media.ID), &archive)
	if !strings.HasPrefix(archive.Archive, f.URL+"/mcp/export?") {
		t.Fatalf("export did not return a signed absolute link: %s", archive.Archive)
	}
	// Its signature holds only the items it names, not the whole gallery.
	widened, _ := url.Parse(archive.Archive)
	query := widened.Query()
	query.Set("object", "upscaled=false")
	widened.RawQuery = query.Encode()
	if res, err := http.Get(widened.String()); err != nil || res.StatusCode != 404 {
		t.Fatalf("a widened export link answered %v, %v", res, err)
	} else {
		res.Body.Close()
	}
	ok("result", `{"action":"export","everything":true}`, &archive)
	res, err := http.Get(archive.Archive)
	if err != nil {
		t.Fatal(err)
	}
	zipped, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || !bytes.HasPrefix(zipped, []byte("PK")) {
		t.Fatalf("the whole gallery's export link answered %d, %d bytes", res.StatusCode, len(zipped))
	}
	var taste struct {
		Preferences struct {
			Likes struct{ Refs []struct{ Kind, ID string } }
		}
	}
	ok("rate_lora", `{"name":"soft","rating":"like"}`, &taste)
	if refs := taste.Preferences.Likes.Refs; len(refs) != 1 || refs[0].Kind != "loras" || refs[0].ID != "soft" {
		t.Fatalf("LoRA rating: %+v", taste)
	}
	if reply := call("edit_library", `{"action":"save","kind":"styles","id":"animate:mist","name":"Mist","data":{"kind":"animate","group":"Action & Story","instruction":"Mist rolls in."}}`); reply.IsError {
		t.Fatalf("an administrator could not edit Library: %+v", reply)
	}
	var mist struct {
		Name    string
		Version int64
	}
	ok("edit_library", `{"action":"save","kind":"styles","id":"animate:mist","name":"Fog","version":1,"data":{"kind":"animate","group":"Action & Story","instruction":"Fog rolls in."}}`, &mist)
	ok("edit_library", `{"action":"revert","kind":"styles","id":"animate:mist","version":2,"from":1}`, &mist)
	if mist.Name != "Mist" || mist.Version != 3 {
		t.Fatalf("revert did not restore the first version: %+v", mist)
	}

	// Settings › Models' default, and the Edit menu's own model, pick the model when none is named.
	f.DB.Models.SetRoles(models.Roles{ImageFast: radiancefake.ColdModel})
	apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"editModel":%q}`, radiancefake.PoolModel), nil, 200).Body.Close()
	for arguments, want := range map[string]string{`{"prompt":"waves"}`: radiancefake.ColdModel,
		fmt.Sprintf(`{"prompt":"waves","references":[%d]}`, uploaded.Media.ID): radiancefake.PoolModel} {
		ok("generate", arguments, &picked)
		if len(picked.Jobs) != 1 || picked.Jobs[0].Model != want {
			t.Fatalf("generate %s ignored the default model: %+v", arguments, picked)
		}
	}

	// An ordinary account sees no administrator tools and only the Library kinds it may read.
	user, err := f.DB.Accounts.SignIn(t.Context(), "fixture user", "A User", false)
	if err != nil {
		t.Fatal(err)
	}
	secret := "studio_mcp_ordinary"
	hash := sha256.Sum256([]byte(secret))
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "INSERT INTO mcp_tokens(id,account_id,label,token_hash,created_at) VALUES (?,?,?,?,?)", "ordinary", user.ID, "User", hex.EncodeToString(hash[:]), 1)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	headers["Authorization"] = "Bearer " + secret
	catalogue := apitest.ReadJSON[struct {
		Result struct {
			Tools []struct {
				Name        string
				InputSchema json.RawMessage
				Annotations struct {
					ReadOnlyHint    bool
					DestructiveHint *bool
				}
			}
		}
	}](t, apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, headers, 200))
	hints := map[string]string{}
	for _, tool := range catalogue.Result.Tools {
		if tool.Name == "accounts" || tool.Name == "edit_library" {
			t.Fatalf("an ordinary account was offered %s", tool.Name)
		}
		if tool.Name == "library" && strings.Contains(string(tool.InputSchema), "profiles") {
			t.Fatal("an ordinary account was offered Library profiles")
		}
		hints[tool.Name] = fmt.Sprint(tool.Annotations.ReadOnlyHint, tool.Annotations.DestructiveHint != nil && *tool.Annotations.DestructiveHint)
	}
	for name, want := range map[string]string{"search": "true false", "result": "true false", "delete_media": "false true", "gallery": "false false", "reset_taste": "false true"} {
		if hints[name] != want {
			t.Fatalf("%s hints are %q, want %q", name, hints[name], want)
		}
	}
	// Nor can it reach another account's taste or Dream by naming it.
	for name, arguments := range map[string]string{"taste": `{"account":%d}`, "edit_taste": `{"account":%d,"likes":{"text":"x","refs":[]}}`,
		"reset_taste": `{"account":%d}`, "judge_dream": `{"action":"pause","account":%d}`} {
		if reply := call(name, fmt.Sprintf(arguments, other.ID)); !reply.IsError {
			t.Fatalf("an ordinary account's %s reached another account: %+v", name, reply)
		}
	}
}
