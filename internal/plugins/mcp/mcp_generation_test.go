package mcp_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// generate checks a call without queueing it, reuse runs a whole set with its prompts adjusted, and
// a comparison's variants take what they leave out from the item it starts from.
func TestMCPToolsDryRunRerunASetAndInheritVariants(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "compare": compare.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "compare": {Enabled: true}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	ok := func(name, arguments string, target any) {
		t.Helper()
		reply := call(name, arguments)
		if reply.IsError {
			t.Fatalf("%s failed: %+v", name, reply)
		}
		if err := json.Unmarshal([]byte(reply.Content[0].Text), target); err != nil {
			t.Fatalf("%s returned %s: %v", name, reply.Content[0].Text, err)
		}
	}
	type queued struct {
		Jobs []struct{ ID int64 }
		Note string
	}

	var plan struct {
		DryRun bool
		Plan   []struct {
			Model         string
			Jobs, Results int
		}
	}
	ok("generate", `{"prompts":["a gum tree","a creek"],"models":["fixture image"],"count":2,"dry_run":true}`, &plan)
	if jobs, err := f.DB.Jobs.ListJobs(t.Context(), 1, 0, 1<<62, 5); err != nil || len(jobs) != 0 || !plan.DryRun || len(plan.Plan) != 1 ||
		plan.Plan[0].Model != radiancefake.ImageModel || plan.Plan[0].Jobs != 2 || plan.Plan[0].Results != 4 {
		t.Fatalf("a dry run should plan two jobs and queue none: %+v %v %v", plan, jobs, err)
	}

	events := apitest.Stream(t, f, "")
	var first queued
	ok("generate", fmt.Sprintf(`{"prompt":"a red gum tree","models":[%q],"seed":7,"steps":12,"title":"Gum Trees","notes":"Trying river gums at dawn."}`, radiancefake.ImageModel), &first)
	// The result tells the model to stop at what was asked, as some add a batch of their own.
	if !strings.Contains(first.Note, "Queue nothing further the user didn't ask for") {
		t.Fatalf("the note should end the request at what was asked: %q", first.Note)
	}
	done := apitest.ReadJSONBytes[jobs.Job](t, apitest.EventOf(t, events, "job.done").Data)
	made, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
	if err != nil || made.SetID == nil || made.SetTitle != "Gum Trees" || made.SetNotes != "Trying river gums at dawn." {
		t.Fatalf("the run should carry the title and notes the call gave: %+v %v", made, err)
	}

	var again queued
	ok("reuse", fmt.Sprintf(`{"set":%d,"swap":{"from":"RED","to":"blue"},"add":"at dusk"}`, *made.SetID), &again)
	if prompt := string(apitest.RequestOf(t, f, again.Jobs[0].ID)["prompt"]); len(again.Jobs) != 1 || prompt != `"a blue gum tree, at dusk"` {
		t.Fatalf("a set run again should adjust its prompt: %s %+v", prompt, again)
	}
	if reply := call("reuse", fmt.Sprintf(`{"set":%d,"swap":{"from":"wattle","to":"banksia"}}`, *made.SetID)); !reply.IsError {
		t.Fatalf("a swap no prompt holds should be refused: %+v", reply)
	}

	// The variants name only what changes; the rest is the source's.
	var compared struct{ JobIDs []int64 }
	ok("variants", fmt.Sprintf(`{"action":"run","source":%d,"vary":{"axis":"size","values":["512x512","768x768"],"base":{}}}`, made.ID), &compared)
	if len(compared.JobIDs) != 2 {
		t.Fatalf("compared %+v", compared)
	}
	sent := apitest.RequestOf(t, f, compared.JobIDs[1])
	if job, err := f.DB.Jobs.Job(t.Context(), 1, compared.JobIDs[1]); err != nil || job.Model != radiancefake.ImageModel ||
		string(sent["prompt"]) != `"a red gum tree"` || string(sent["num_inference_steps"]) != "12" || string(sent["seed"]) != "7" || !strings.Contains(string(sent["size"]), "768") {
		t.Fatalf("a variant should inherit its source's model and settings: %+v %s %v", job, sent, err)
	}
}

// A call is one set and group in its prompts' order, whatever titles its prompts have, and a later
// call in the conversation under the same title joins it.
func TestMCPGenerateGroupsByTitle(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	generate := func(turn, arguments string) []int64 {
		t.Helper()
		headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
			"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25",
			"X-Studio-Conversation-Id": "talk", "X-Studio-Turn-Id": turn}
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":%s}}`, arguments)
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
		var out struct{ Jobs []struct{ ID int64 } }
		if reply.IsError || json.Unmarshal([]byte(reply.Content[0].Text), &out) != nil {
			t.Fatalf("generate failed: %+v", reply)
		}
		ids := make([]int64, len(out.Jobs))
		for i, job := range out.Jobs {
			ids[i] = job.ID
		}
		return ids
	}
	job := func(id int64) jobs.Job {
		t.Helper()
		j, err := f.DB.Jobs.Job(t.Context(), 1, id)
		if err != nil || j.SetID == nil {
			t.Fatalf("job %d: %+v %v", id, j, err)
		}
		return j
	}
	first := generate("one", fmt.Sprintf(`{"prompts":["a tabby cat","a beagle","a black cat"],"title":"Pets","titles":["Tabby","Beagle","Black Cat"],"models":[%q],"count":1,"notes":"At home."}`, radiancefake.ImageModel))
	later := generate("two", fmt.Sprintf(`{"prompt":"a ginger cat","title":"pets","models":[%q],"count":1}`, radiancefake.ImageModel))
	untitled := generate("two", fmt.Sprintf(`{"prompts":["a finch","a wren"],"titles":["Finch","Wren"],"models":[%q],"count":1}`, radiancefake.ImageModel))
	tabby, finch := job(first[0]), job(untitled[0])
	for i, want := range []string{"a tabby cat", "a beagle", "a black cat"} {
		if j := job(first[i]); j.Prompt != want || *j.SetID != *tabby.SetID || j.GroupID != tabby.GroupID || j.SetTitle != "Pets" || j.SetNotes != "At home." {
			t.Fatalf("prompt %d should join the call's titled run: %+v", i+1, j)
		}
	}
	if ginger := job(later[0]); *ginger.SetID != *tabby.SetID || ginger.GroupID != tabby.GroupID {
		t.Fatalf("a later call under the title should join it: %+v", ginger)
	}
	if wren := job(untitled[1]); *wren.SetID != *finch.SetID || wren.GroupID != finch.GroupID || wren.GroupID == tabby.GroupID {
		t.Fatalf("a call with only its prompts' titles should be one run of its own: %+v %+v", finch, wren)
	}
}

// An edit on a model that edits no pictures is refused before anything is queued.
func TestMCPGenerateRefusesAnEditOnAModelThatDoesNotEdit(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	picture := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "a harbour", Width: 64, Height: 64}})[0]
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompt":"the harbour at night","references":[%d],"models":[%q]}}}`,
		picture, radiancefake.ColdModel)
	reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	if !reply.IsError || !strings.Contains(reply.Content[0].Text, "edits no pictures") {
		t.Fatalf("an edit on a model that doesn't edit should be refused: %+v", reply)
	}
	if jobs, err := f.DB.Jobs.ListJobs(t.Context(), 1, 0, 1<<62, 5); err != nil || len(jobs) != 0 {
		t.Fatalf("nothing should be queued: %v %v", jobs, err)
	}
}
