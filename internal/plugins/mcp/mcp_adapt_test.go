package mcp_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// adapter stands before the fake Radiance: it answers the writer that adapts a prompt, by the guide it
// was given, and keeps what each image model was sent.
type adapter struct {
	mu      sync.Mutex
	systems []string
	sent    map[string][2]string
	broken  bool
	fake    http.Handler
}

func (d *adapter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	data, _ := io.ReadAll(r.Body)
	r.Body = io.NopCloser(bytes.NewReader(data))
	var body struct {
		Model, Prompt string
		Negative      string `json:"negative_prompt"`
		Messages      []struct{ Content json.RawMessage }
	}
	_ = json.Unmarshal(data, &body)
	if d.answered(w, r.URL.Path, body.Model, body.Prompt, body.Negative, body.Messages) {
		return
	}
	d.fake.ServeHTTP(w, r)
}

// answered notes a request and answers one to adapt a prompt.
func (d *adapter) answered(w http.ResponseWriter, path, model, prompt, negative string, messages []struct{ Content json.RawMessage }) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	switch path {
	case "/v1/images/generations":
		d.sent[model] = [2]string{prompt, negative}
	case "/v1/chat/completions":
		var system, asked string
		_, _ = json.Unmarshal(messages[0].Content, &system), json.Unmarshal(messages[len(messages)-1].Content, &asked)
		if strings.Contains(system, "Adapt a finished visual generation prompt") {
			d.systems = append(d.systems, system)
			if d.broken {
				apitest.ChatReply(w, "")
				return true
			}
			reply := map[string]string{"text": "prose: " + asked}
			if strings.Contains(system, "Write tags.") {
				reply["text"] = "tags: " + asked
			}
			if strings.Contains(system, "Also adapt the negative prompt") {
				reply["negative"] = "adapted fog"
			}
			text, _ := json.Marshal(reply)
			apitest.ChatReply(w, string(text))
			return true
		}
	}
	return false
}

// A prompt queued for several models is adapted as it runs to each one's prompting guide, once for
// those that share a guide, and is left as written with enhance off, for a model without a guide and
// for one whose guide the conversation has had.
func TestGenerateAdaptsAPromptToEachModelsGuide(t *testing.T) {
	t.Parallel()
	seen := &adapter{sent: map[string][2]string{}, fake: radiancefake.New()}
	upstream := httptest.NewServer(seen)
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	if err := records.Import(t.Context(), f.DB, []records.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Tags", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.PoolModel, Name: "Tags Too", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.InpaintModel, Name: "Prose", Data: []byte(`{"instruction":"Rules:\n- Write prose.\n- For edits, lead with the change.\n\nImage rules:\n- One scene.\n\nVideo rules:\n- Beats in order."}`)},
	}); err != nil {
		t.Fatal(err)
	}
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	events := apitest.Stream(t, f, "")
	// made queues a call in a conversation and returns what each model was sent, the writer's
	// instructions and each job's steps.
	tool, last := "generate", int64(0)
	made := func(conversation, arguments string, count int) (map[string][2]string, []string, map[string][]string) {
		t.Helper()
		seen.mu.Lock()
		seen.sent, seen.systems = map[string][2]string{}, nil
		seen.mu.Unlock()
		headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
			"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", "X-Studio-Conversation-Id": conversation}
		reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, tool, arguments), headers, 200)).Result
		if reply.IsError {
			t.Fatalf("%s failed: %+v", tool, reply)
		}
		steps := map[string][]string{}
		for range count {
			ev := apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "job.done" || ev.Kind == "job.failed" })
			if ev.Kind != "job.done" {
				t.Fatalf("job failed: %s", ev.Data)
			}
			done := apitest.ReadJSONBytes[jobs.Job](t, ev.Data)
			last = done.Results[0].ID
			item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", done.Results[0].ID), "", nil, 200))
			for _, step := range item.History {
				steps[done.Model] = append(steps[done.Model], strings.TrimSuffix(string(step.Step)+" "+step.Detail, " "))
			}
		}
		seen.mu.Lock()
		defer seen.mu.Unlock()
		return seen.sent, seen.systems, steps
	}
	all := fmt.Sprintf(`"models":[%q,%q,%q],"count":1`, radiancefake.ImageModel, radiancefake.PoolModel, radiancefake.InpaintModel)

	sent, systems, steps := made("all", `{"prompt":"a gum tree",`+all+`}`, 3)
	for model, want := range map[string]string{radiancefake.ImageModel: "tags: a gum tree", radiancefake.PoolModel: "tags: a gum tree",
		radiancefake.InpaintModel: "prose: a gum tree"} {
		if got := sent[model][0]; got != want {
			t.Errorf("%s was sent %q, want %q", model, got, want)
		}
	}
	if len(systems) != 2 {
		t.Errorf("two guides took %d rewrites", len(systems))
	}
	for _, system := range systems {
		if strings.Contains(system, "Write prose.") && (strings.Contains(system, "Beats in order") || strings.Contains(system, "For edits") || !strings.Contains(system, "One scene")) {
			t.Errorf("a picture's writer should read only the guide's rules for one: %s", system)
		}
	}
	if !slices.Contains(steps[radiancefake.InpaintModel], "adapted Prose (version 1)") {
		t.Errorf("the items' steps: %q", steps)
	}

	// The conversation has the guides now, which differ, so one prompt still can't suit them all.
	if sent, _, _ = made("all", `{"prompt":"a creek",`+all+`}`, 3); sent[radiancefake.ImageModel][0] != "tags: a creek" || sent[radiancefake.InpaintModel][0] != "prose: a creek" {
		t.Errorf("a second call sent %q", sent)
	}
	one := fmt.Sprintf(`"models":[%q],"count":1`, radiancefake.InpaintModel)
	if sent, systems, _ = made("all", `{"prompt":"a ridge",`+one+`}`, 1); sent[radiancefake.InpaintModel][0] != "a ridge" || len(systems) != 0 {
		t.Errorf("a model whose guide the conversation has was sent %q", sent)
	}
	// A conversation that asked for the guides has them before its first picture.
	apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"models","arguments":{"kind":"image","guides":true}}}`,
		map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
			"MCP-Protocol-Version": "2025-11-25", "X-Studio-Conversation-Id": "read"}, 200).Body.Close()
	if sent, systems, _ = made("read", `{"prompt":"a ford",`+one+`}`, 1); sent[radiancefake.InpaintModel][0] != "a ford" || len(systems) != 0 {
		t.Errorf("a model whose guide the conversation read was sent %q", sent)
	}
	if sent, systems, _ = made("off", `{"prompt":"a gum tree","enhance":"off",`+all+`}`, 3); sent[radiancefake.ImageModel][0] != "a gum tree" || sent[radiancefake.InpaintModel][0] != "a gum tree" || len(systems) != 0 {
		t.Errorf("enhance off sent %q", sent)
	}
	if sent, _, _ = made("negative", `{"prompt":"a dam","negative_prompt":"fog",`+one+`}`, 1); sent[radiancefake.InpaintModel] != [2]string{"prose: a dam", "adapted fog"} {
		t.Errorf("a negative prompt should be adapted with its prompt: %q", sent)
	}
	// Asked for by name, it adapts whatever the conversation has had; one that fails runs as written.
	if sent, _, _ = made("all", `{"prompt":"a weir","enhance":"guides",`+one+`}`, 1); sent[radiancefake.InpaintModel][0] != "prose: a weir" {
		t.Errorf("enhance guides sent %q", sent)
	}
	// A picture run again on a model with another guide is adapted to it, unless the call says how it runs.
	tool = "reuse"
	weir := last
	for arguments, want := range map[string][]string{
		`"model":"` + radiancefake.PoolModel + `"`:                                    {radiancefake.PoolModel, "tags: a weir"},
		`"model":"` + radiancefake.PoolModel + `","enhance":"off"`:                    {radiancefake.PoolModel, "a weir"},
		`"model":"` + radiancefake.PoolModel + `","prompt":"a lock"`:                  {radiancefake.PoolModel, "a lock"},
		`"model":"` + radiancefake.InpaintModel + `"`:                                 {radiancefake.InpaintModel, "a weir"},
		`"settings":{"seed":3}`:                                                       {radiancefake.InpaintModel, "a weir"},
		`"model":"` + radiancefake.PoolModel + `","enhance_add_ons":[]`:               {radiancefake.PoolModel, "a weir"},
		`"model":"` + radiancefake.PoolModel + `","swap":{"from":"weir","to":"mill"}`: {radiancefake.PoolModel, "tags: a mill"},
	} {
		if sent, _, _ = made("again", fmt.Sprintf(`{"ids":[%d],"count":1,%s}`, weir, arguments), 1); sent[want[0]][0] != want[1] {
			t.Errorf("reuse with %s sent %q, want %q", arguments, sent, want)
		}
	}
	// A person's own words run as they typed them.
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"a quay","enhance":"off"}}`, radiancefake.InpaintModel), nil, 202).Body.Close()
	typed := apitest.ReadJSONBytes[jobs.Job](t, apitest.EventOf(t, events, "job.done").Data).Results[0].ID
	if sent, _, _ = made("again", fmt.Sprintf(`{"ids":[%d],"count":1,"model":%q}`, typed, radiancefake.PoolModel), 1); sent[radiancefake.PoolModel][0] != "a quay" {
		t.Errorf("a typed prompt reused on another model was sent %q", sent)
	}
	tool = "generate"
	apitest.Exec(t, f, `DELETE FROM library_items WHERE kind='guides' AND id=?`, radiancefake.PoolModel)
	pool := fmt.Sprintf(`{"prompt":"a pier","enhance":"guides","models":[%q],"count":1}`, radiancefake.PoolModel)
	if sent, systems, _ = made("none", pool, 1); sent[radiancefake.PoolModel][0] != "a pier" || len(systems) != 0 {
		t.Errorf("a model without a guide was sent %q", sent)
	}
	seen.mu.Lock()
	seen.broken = true
	seen.mu.Unlock()
	if sent, systems, _ = made("broken", `{"prompt":"a jetty",`+one+`}`, 1); sent[radiancefake.InpaintModel][0] != "a jetty" || len(systems) == 0 {
		t.Errorf("a prompt that couldn't be adapted should run as written: %q", sent)
	}
}
