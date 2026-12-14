package httpapi_test

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestVideoStartingFromAClipExtendsItFromItsHiddenLastFrame(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	clip := addItems(t, f, []fixtureItem{{"video", "a creek", "", "{}", 64, 64, 1000}})[0]
	body := fmt.Sprintf(`{"kind":"video","model":%q,"parentId":%d,"action":"animate",
		"request":{"prompt":"the water runs on","references":[{"id":%d,"role":"start"}]}}`, radiancefake.VideoModel, clip, clip)
	if checked := readJSON[struct{ Problems []any }](t, request(t, f, "POST", "/api/jobs/check", body, nil, 200)); len(checked.Problems) != 0 {
		t.Fatalf("the check refused a clip to extend: %+v", checked)
	}
	queued := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", body, nil, 202))
	job, err := f.db.JobRequest(t.Context(), 1, queued.ID)
	if err != nil {
		t.Fatal(err)
	}
	if job.Action != "extend" || job.ParentID == nil || *job.ParentID != clip || len(job.References) != 1 || job.References[0].ID == clip {
		t.Fatalf("the clip was not extended: %+v", job)
	}
	frame, err := f.db.Media(t.Context(), 1, job.References[0].ID)
	if err != nil || frame.Kind != "image" || !frame.Hidden || frame.ParentID == nil || *frame.ParentID != clip {
		t.Fatalf("the last frame should be the clip's hidden image: %+v %v", frame, err)
	}
}
