package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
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
	queued := apitest.ReadJSON[store.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202))
	job, err := f.DB.JobRequest(t.Context(), 1, queued.ID)
	if err != nil {
		t.Fatal(err)
	}
	if job.Action != "extend" || job.ParentID == nil || *job.ParentID != clip || len(job.References) != 1 || job.References[0].ID == clip {
		t.Fatalf("the clip was not extended: %+v", job)
	}
	frame, err := f.DB.Media(t.Context(), 1, job.References[0].ID)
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
	apitest.Request(t, f, "POST", "/api/plugins/chat/assistant/trail-step", body, nil, 202).Body.Close()
	var step trailStep
	if err := json.Unmarshal(apitest.EventOf(t, events, "chat.trail-step").Data, &step); err != nil || step.Error != "" || len(step.JobIDs) != 1 {
		t.Fatalf("the step: %+v %v", step, err)
	}
	job, err := f.DB.JobRequest(t.Context(), 1, step.JobIDs[0])
	if err != nil || job.Action != "extend" || len(job.References) != 1 {
		t.Fatalf("the step's job should extend the clip: %+v %v", job, err)
	}
	var frames []int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.Query("SELECT id FROM media WHERE parent_id=? AND action='frame'", clip)
		if err != nil {
			return err
		}
		frames, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(frames) != 1 || frames[0] != job.References[0].ID {
		t.Fatalf("the clip's frames %v, the job's %d", frames, job.References[0].ID)
	}
}
