package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestVideoStartingFromAClipExtendsItFromItsHiddenLastFrame(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	clip := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "video", Prompt: "a creek", Params: "{}", Width: 64, Height: 64, Created: 1000}})[0]
	body := fmt.Sprintf(`{"kind":"video","model":%q,"parentId":%d,"action":"animate",
		"request":{"prompt":"the water runs on","references":[{"id":%d,"role":"start"}]}}`, radiancefake.VideoModel, clip, clip)
	if checked := apitest.ReadJSON[struct{ Problems []any }](t, apitest.Request(t, f, "POST", "/api/jobs/check", body, nil, 200)); len(checked.Problems) != 0 {
		t.Fatalf("the check refused a clip to extend: %+v", checked)
	}
	queued := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202))
	job, err := f.DB.Jobs.JobRequest(t.Context(), 1, queued.ID)
	if err != nil {
		t.Fatal(err)
	}
	if job.Action != "extend" || job.ParentID == nil || *job.ParentID != clip || len(job.References) != 1 || job.References[0].ID == clip {
		t.Fatalf("the clip was not extended: %+v", job)
	}
	frame, err := f.DB.Items.Media(t.Context(), 1, job.References[0].ID)
	if err != nil || frame.Kind != "image" || !frame.Hidden || frame.ParentID == nil || *frame.ParentID != clip {
		t.Fatalf("the last frame should be the clip's hidden image: %+v %v", frame, err)
	}
}

// An Iterate step from a clip saves one last frame, the one its job starts from: checking the step
// before writing it saves none.
func TestATrailStepFromAClipSavesOnlyTheFrameItUses(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	clip := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "video", Prompt: "a creek", Params: "{}", Width: 64, Height: 64, Created: 1000}})[0]
	events := apitest.Stream(t, f, "")
	body := fmt.Sprintf(`{"trail":"trail:creek","key":"k1","model":%q,"basePrompt":"a creek","change":"fixture:reply {\"prompt\":\"the water runs on\"}",
		"job":{"kind":"video","model":%q,"request":{"prompt":"a creek","references":[{"id":%d,"role":"start"}]}}}`, radiancefake.ChatModel, radiancefake.VideoModel, clip)
	apitest.Request(t, f, "POST", "/api/assistant/trail-step", body, nil, 202).Body.Close()
	var step trailStep
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.trail-step").Data, &step); err != nil || step.Error != "" || len(step.JobIDs) != 1 {
		t.Fatalf("the step: %+v %v", step, err)
	}
	job, err := f.DB.Jobs.JobRequest(t.Context(), 1, step.JobIDs[0])
	if err != nil || job.Action != "extend" || len(job.References) != 1 {
		t.Fatalf("the step's job should extend the clip: %+v %v", job, err)
	}
	var frames []int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.Query("SELECT id FROM media WHERE parent_id=? AND action='frame'", clip)
		if err != nil {
			return err
		}
		frames, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(frames) != 1 || frames[0] != job.References[0].ID {
		t.Fatalf("the clip's frames %v, the job's %d", frames, job.References[0].ID)
	}
}

// namesIdeas streams idea to a request for ideas, and reports whether it was one.
func namesIdeas(w io.Writer, asked, idea string) bool {
	if _, ok := ideastest.Reply(asked); !ok {
		return false
	}
	reply, _ := json.Marshal(ideastest.Ideas(idea))
	fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", reply)
	return true
}

// A clip's motion prompt is written from the frame it ends on, by a writer that reads images.
func TestExtendWritesMotionFromTheClipsLastFrame(t *testing.T) {
	t.Parallel()
	seen := make(chan string, 4)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"cloud/fixture-vision","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}}]}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		seen <- string(body)
		w.Header().Set("Content-Type", "text/event-stream")
		if namesIdeas(w, string(body), "the water runs on") {
			return
		}
		io.WriteString(w, `data: {"choices":[{"index":0,"delta":{"content":"{\"prompt\":\"The water runs on.\"}"},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(gateway.Close)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	})
	clip := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "video", Prompt: "a creek", Params: "{}", Width: 64, Height: 64, Created: 1000}})[0]
	body := fmt.Sprintf(`{"ids":[%d],"model":"cloud/fixture-vision","generationModel":%q,"seconds":5}`, clip, radiancefake.VideoModel)
	out := apitest.ReadJSON[struct {
		Prompts []struct{ Prompt, Error string }
	}](t, apitest.Request(t, f, "POST", "/api/assistant/animate/prompts", body, nil, 200))
	if len(out.Prompts) != 1 || out.Prompts[0].Prompt != "The water runs on." {
		t.Fatalf("no motion prompt for the clip: %+v", out)
	}
	if !strings.Contains(<-seen, `"image_url"`) {
		t.Fatal("the writer was not shown the clip's last frame")
	}
}

// A clip's Extend menu is offered ideas for what happens next, from the frame it ends on.
func TestMotionIdeasForAClipGoByItsLastFrame(t *testing.T) {
	t.Parallel()
	seen := make(chan string, 4)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"cloud/fixture-vision","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}}]}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		seen <- string(body)
		reply, _ := json.Marshal(`{"motion":[{"label":"Bank Gives Way","beats":["The bank slides into the water.","The creek turns brown."],"camera":"The camera follows it down."}]}`)
		fmt.Fprintf(w, `{"choices":[{"message":{"role":"assistant","content":%s},"finish_reason":"stop"}]}`, reply)
	}))
	t.Cleanup(gateway.Close)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	})
	clip := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "video", Prompt: "a creek", Params: "{}", Width: 64, Height: 64, Created: 1000}})[0]
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"textModel":"cloud/fixture-vision"}`, nil, 200).Body.Close()
	out := apitest.ReadJSON[struct{ Motion []struct{ Label string } }](t, apitest.Request(t, f, "POST", "/api/assistant",
		fmt.Sprintf(`{"action":"next-steps","model":"cloud/fixture-vision","mediaId":%d,"mode":"animate"}`, clip), nil, 200))
	if len(out.Motion) != 1 || out.Motion[0].Label != "Bank Gives Way" {
		t.Fatalf("no ideas for the clip: %+v", out)
	}
	if asked := <-seen; !strings.Contains(asked, `"image_url"`) || !strings.Contains(asked, "the frame it ends on") {
		t.Fatalf("the ideas weren't asked for from its last frame: %s", asked)
	}
	apitest.Request(t, f, "POST", "/api/assistant", fmt.Sprintf(`{"action":"next-steps","model":"cloud/fixture-vision","mediaId":%d,"mode":"edit"}`, clip), nil, 400).Body.Close()
}

// A template for one of images or clips is refused for the other as change templates are, and in a mixed
// batch fails only the items it doesn't suit.
func TestAnimateRefusesATemplateForTheOtherKindOfItem(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	apitest.Request(t, f, "PUT", "/api/library/items/styles/drift", `{"name":"Drift","data":{"kind":"animate","instruction":"It drifts.","group":"Camera","actions":["animate"]}}`, nil, 201).Body.Close()
	added := apitest.AddItems(t, f, []apitest.FixtureItem{
		{Kind: "image", Prompt: "a pond", Params: "{}", Width: 64, Height: 64, Created: 1000},
		{Kind: "video", Prompt: "a creek", Params: "{}", Width: 64, Height: 64, Created: 1000},
	})
	still, clip := added[0], added[1]
	const refusal = "Choose a known Library style"
	body := func(theme string, ids ...int64) string {
		sent, _ := json.Marshal(map[string]any{"ids": ids, "model": radiancefake.ChatModel, "generationModel": radiancefake.VideoModel, "seconds": 5, "theme": theme})
		return string(sent)
	}
	type answer struct {
		Prompts []struct {
			ID            int64
			Prompt, Error string
		}
		Jobs []jobs.Job
	}
	for _, c := range []struct {
		theme         string
		suits, doesnt int64
	}{{"animate:settle", clip, still}, {"animate:pick-next", clip, still}, {"drift", still, clip}} {
		for path, ok := range map[string]int{"/api/assistant/animate/prompts": 200, "/api/assistant/animate": 202} {
			response := apitest.Request(t, f, "POST", path, body(c.theme, c.doesnt), nil, 400)
			said, _ := io.ReadAll(response.Body)
			response.Body.Close()
			if !strings.Contains(string(said), refusal) {
				t.Errorf("%s of the wrong item said %s", c.theme, said)
			}
			mixed := apitest.ReadJSON[answer](t, apitest.Request(t, f, "POST", path, body(c.theme, still, clip), nil, ok))
			for _, p := range mixed.Prompts {
				if suits := p.ID == c.suits; suits != (p.Prompt != "") || suits != (p.Error == "") || !suits && p.Error != refusal {
					t.Errorf("%s in a mixed batch: %+v", c.theme, mixed.Prompts)
				}
			}
			if ok == 202 && (len(mixed.Jobs) != 1 || mixed.Jobs[0].ParentID == nil || *mixed.Jobs[0].ParentID != c.suits) {
				t.Errorf("%s in a mixed batch queued %+v", c.theme, mixed.Jobs)
			}
		}
	}
}
