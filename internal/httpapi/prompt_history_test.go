package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// stepsOf is a history in short: each step, the model's name and what it says.
func stepsOf(h provenance.PromptHistory) []string {
	out := []string{}
	for _, step := range h {
		out = append(out, strings.Join(slices.DeleteFunc([]string{string(step.Step), step.ModelName, step.Detail}, func(s string) bool { return s == "" }), "|"))
	}
	return out
}

func TestAnItemKeepsTheStepsItsPromptTook(t *testing.T) {
	t.Parallel()
	_, url := recordingRadiance(t)
	f := actionStudioAt(t, url)
	if err := records.Import(t.Context(), f.DB, []records.Entry{
		{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Data: []byte(`{"kind":"image","defaults":{"guidance_scale":4}}`)},
		{Kind: "guides", ID: "sdxl", Name: "SDXL", Data: []byte(`{"instruction":"Write tags.","negative":"watermark"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	made := func(body string) items.Media {
		t.Helper()
		job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202))
		if ev := apitest.Until(t, events, func(ev apitest.Event) bool { return ev.Kind == "job.done" || ev.Kind == "job.failed" }); ev.Kind != "job.done" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		done, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
		if err != nil {
			t.Fatal(err)
		}
		return apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", done.ResultIDs[0]), "", nil, 200))
	}
	body := func(request, rest string) string {
		return `{"kind":"image","model":"` + radiancefake.ImageModel + `","request":{` + request + `}` + rest + `}`
	}
	check := func(what string, got items.Media, want ...string) {
		t.Helper()
		if steps := stepsOf(got.History); len(steps) != len(want) || !slices.EqualFunc(steps, want, func(a, b string) bool {
			return a == b || strings.HasSuffix(b, "*") && strings.HasPrefix(a, b[:len(b)-1])
		}) {
			t.Errorf("%s took %q, want %q", what, steps, want)
		}
	}

	check("a prompt sent as typed", made(body(`"prompt":"a gum tree","enhance":"off","enhanceAddOns":[]`, "")))
	const typed = `fixture:reply {"text":"a tall gum tree"}`
	enhanced := made(body(`"prompt":`+strconv.Quote(typed)+`,"enhance":"improve:tidy","enhanceAddOns":["guides"]`, ""))
	check("an enhanced prompt", enhanced, "typed", "enhanced|*", "guide|SDXL (version 1)", "sent|*")
	if h := enhanced.History; len(h) == 4 && (h[0].Prompt != typed || h[1].Prompt != "a tall gum tree" || h[1].ModelName == "" || h[1].Negative != "" || h[2].Negative != "watermark" || h[3].Changed) {
		t.Errorf("each step should hold the words after it: %+v", h)
	}
	if enhanced.Prompt != typed {
		t.Errorf("the item should keep the prompt asked for, not %q", enhanced.Prompt)
	}

	// A rerun starts from the prompt asked for, with the steps to it and none of the last run's.
	parent := fmt.Sprintf(`,"parentId":%d,"action":"recreate"`, enhanced.ID)
	check("a rerun as written", made(body(`"prompt":`+strconv.Quote(typed)+`,"enhance":"off","enhanceAddOns":[]`, parent)))
	changed := made(body(`"prompt":"a dead gum tree","enhance":"off","enhanceAddOns":[]`, parent))
	check("a rerun changed by hand", changed, "asked", "edited", "sent|*")
	again := fmt.Sprintf(`,"parentId":%d,"action":"recreate"`, changed.ID)
	check("a rerun of that", made(body(`"prompt":"a dead gum tree","enhance":"off","enhanceAddOns":[]`, again)), "asked", "edited", "sent|*")

	// The composer sends what it did; a change by hand since is a step of its own.
	steps := `"history":[{"step":"asked","prompt":"a dead gum tree"},{"step":"changed","model":"` + radiancefake.ChatModel + `","detail":"at dusk","prompt":"a dead gum tree at dusk"}]`
	check("a composer's change", made(body(`"prompt":"a dead gum tree at dusk, wide","enhance":"off","enhanceAddOns":[],`+steps, again)),
		"asked", "edited", "changed|*", "edited", "sent|*")
	check("steps no screen makes", made(body(`"prompt":"a gum tree","enhance":"off","enhanceAddOns":[],"history":[{"step":"dream","detail":"Made up","prompt":"a gum tree"}]`, "")))
}

func TestAnItemFromBeforeHistoriesShowsOnlyWhatIsKnown(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	ids := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "a gum tree"}, {Kind: "image", Prompt: "a gum tree"}})
	apitest.Exec(t, f, `UPDATE media SET settings = '{"sent":"a tall gum tree"}' WHERE id = ?`, ids[0])
	read := func(id int64) provenance.PromptHistory {
		return apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", id), "", nil, 200)).History
	}
	if h := read(ids[0]); len(h) != 2 || h[0].Step != provenance.StepAsked || h[1].Step != provenance.StepSent || h[1].Prompt != "a tall gum tree" {
		t.Errorf("an older item shows %+v", h)
	}
	if h := read(ids[1]); h != nil {
		t.Errorf("an older item sent as asked shows %+v", h)
	}
}

func TestASwitchedPromptNamesBothModels(t *testing.T) {
	t.Parallel()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		io.WriteString(w, `{"error":"usage limit reached"}`)
	}))
	t.Cleanup(gateway.Close)
	local := httptest.NewServer(radiancefake.New())
	t.Cleanup(local.Close)
	f := apitest.PluginStudio(t, local.URL, map[string]plugin.Plugin{"cloud": cloud.Plugin{}, "mcp": mcp.Plugin{}}, map[string]config.Plugin{
		"cloud": {Enabled: true, Settings: map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}},
		"mcp":   {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}},
	})
	localFallback(t, f, "grok-imagine-image", radiancefake.ImageModel)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","provider":"cloud","model":"grok-imagine-image","request":{"prompt":"A gum tree"}}`, nil, 202).Body.Close()
	var done jobs.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &done); err != nil {
		t.Fatal(err)
	}
	item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", done.Results[0].ID), "", nil, 200))
	steps := stepsOf(item.History)
	if len(steps) != 3 || steps[0] != "typed" || !strings.HasSuffix(steps[1], "Switched from Grok Imagine Image at the cloud limit") || !strings.HasPrefix(steps[2], "sent|") ||
		item.History[1].ModelName == "" || item.History[1].ModelName != item.History[2].ModelName {
		t.Errorf("a switched job took %q", steps)
	}
	job := apitest.ReadJSON[struct{ Steps provenance.PromptHistory }](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d/history", done.ID), "", nil, 200))
	if got := stepsOf(job.Steps); !slices.Equal(got, steps) {
		t.Errorf("its job took %q, its item %q", got, steps)
	}

	// Agents read it with the item, models by name alone.
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	reply := apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
		fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"result","arguments":{"action":"get","ids":[%d]}}}`, item.ID),
		map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
			"MCP-Protocol-Version": "2025-11-25"}, 200)).Result
	if len(reply.Content) == 0 || !strings.Contains(reply.Content[0].Text, `"promptHistory":[`) || !strings.Contains(reply.Content[0].Text, "at the cloud limit") {
		t.Errorf("the item's details tool should give its history: %+v", reply)
	}
}

func TestAFailedJobKeepsItsSteps(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"fixture:cut a gum tree","enhance":"improve:tidy","history":[{"step":"typed","prompt":"a gum tree"},{"step":"changed","detail":"cut it","prompt":"fixture:cut a gum tree"}]}}`, nil, 202))
	apitest.EventOf(t, events, "job.failed")
	url := fmt.Sprintf("/api/jobs/%d/history", job.ID)
	if got := stepsOf(apitest.ReadJSON[struct{ Steps provenance.PromptHistory }](t, apitest.Request(t, f, "GET", url, "", nil, 200)).Steps); !slices.Equal(got, []string{"typed", "changed|cut it"}) {
		t.Errorf("a failed job took %q", got)
	}
	apitest.Request(t, f, "GET", "/api/jobs/999/history", "", nil, 404).Body.Close()
}
