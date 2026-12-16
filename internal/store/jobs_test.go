package store

import (
	"database/sql"
	"errors"
	"maps"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/h3"
)

// An upscale replaces its image's earlier copy, and one that finishes after its image was deleted
// is deleted too, rather than kept as a hidden copy for good.
func TestUpscaleReplacesCopyAndFollowsDeletedImage(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	var image int64
	if err := db.write.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
		VALUES (?,'image','a.png',64,64,0,'image/png','gum','m',0) RETURNING id`, a.ID).Scan(&image); err != nil {
		t.Fatal(err)
	}
	upscale := func() Job {
		t.Helper()
		var job int64
		if err := db.write.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,parent_id,status,created_at,updated_at)
			VALUES (?,'upscale','imagesr','{}',?,'running',0,0) RETURNING id`, a.ID, image).Scan(&job); err != nil {
			t.Fatal(err)
		}
		return Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")}
	}
	complete := func(j Job, path string) Job {
		t.Helper()
		done, err := db.CompleteJob(ctx, j, []Media{{Kind: "image", Path: path, Width: 128, Height: 128, MIME: "image/png"}})
		if err != nil {
			t.Fatal(err)
		}
		return done
	}
	first := complete(upscale(), "b.png")
	second := complete(upscale(), "c.png")
	if _, err := db.Media(ctx, a.ID, first.Results[0].ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("the earlier copy was kept: %v", err)
	}
	late := upscale()
	if _, err := db.DeleteMedia(ctx, a.ID, image); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Media(ctx, a.ID, second.Results[0].ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("deleting the image kept its copy: %v", err)
	}
	if done := complete(late, "d.png"); len(done.Results) != 0 {
		t.Fatalf("an upscale of a deleted image was kept: %+v", done.Results)
	}
}

// The queue reads what a run asked for and how far each unfinished group has got from the summary
// and the queue state.
func TestQueueSummaryAndGroupProgress(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	var refs []Reference
	for range 2 {
		var id int64
		if err := db.write.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','a.png',1,1,0,'image/png','','m',0) RETURNING id`, a.ID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		refs = append(refs, Reference{id, "reference"})
	}
	asked := Job{AccountID: a.ID, Kind: "image", Model: "m", References: refs,
		Request: []byte(`{"prompt":"gum","negative_prompt":"blur","loras":["ink:0.8",3],"num_inference_steps":8,"seed":42,"seconds":5}`)}
	if _, err := db.CreateJobBatch(ctx, []Job{asked}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := db.write.ExecContext(ctx, "UPDATE jobs SET status='done', group_id=1"); err != nil {
		t.Fatal(err)
	}
	// Group 1 has two done and work left; group 2's done job has nothing left to count towards.
	for _, job := range []struct {
		status string
		group  int
	}{{"done", 1}, {"running", 1}, {"queued", 1}, {"done", 2}} {
		if _, err := db.write.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,group_id,created_at,updated_at)
			VALUES (?,'image','m','{}',?,?,0,0)`, a.ID, job.status, job.group); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := db.ListJobs(ctx, a.ID, 0, 1<<62, 10)
	if err != nil {
		t.Fatal(err)
	}
	summary := jobs[len(jobs)-1].RequestSummary
	if summary == nil || summary.NegativePrompt == nil || *summary.NegativePrompt != "blur" || *summary.Steps != 8 || *summary.Seed != "42" ||
		*summary.Seconds != "5" || !slices.Equal(summary.Loras, []string{"ink:0.8"}) || !slices.Equal(summary.References, []int64{refs[0].ID, refs[1].ID}) {
		t.Fatalf("summary left out what the run asked for: %+v", summary)
	}
	state, err := db.QueueState(ctx, a.ID)
	if err != nil || !maps.Equal(state.Done, map[int64]int{1: 2}) {
		t.Fatalf("done counts: %+v %v", state.Done, err)
	}
}

// A job's title is what its prompt describes, without H3's prompt format.
func TestJobTitleDropsPromptFormat(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	prompt := h3.FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] A harbour at dusk, gulls overhead."
	var id int64
	if err := db.write.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,prompt,status,created_at,updated_at)
		VALUES (?,'video','h3','{}',?,'queued',0,0) RETURNING id`, a.ID, prompt).Scan(&id); err != nil {
		t.Fatal(err)
	}
	job, err := db.Job(ctx, a.ID, id)
	if err != nil || job.Title != "A harbour at dusk, gulls overhead." {
		t.Fatalf("title %q, %v", job.Title, err)
	}
}

// A chat reply that queues its images in several calls makes one group, so the queue shows its
// running and waiting jobs together; another reply makes its own.
func TestARunsCallsShareOneGroup(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	queue := func(run string) []Job {
		jobs := []Job{
			{AccountID: a.ID, Kind: "image", Model: "m", Origin: "chat", Run: run, Request: []byte(`{"prompt":"a lighthouse"}`)},
			{AccountID: a.ID, Kind: "image", Model: "m", Origin: "chat", Run: run, Request: []byte(`{"prompt":"a red bicycle"}`)},
		}
		saved, err := db.CreateJobBatch(ctx, jobs, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return saved
	}
	first, second, other := queue("c:1"), queue("c:1"), queue("c:2")
	for _, j := range append(second, first[1]) {
		if j.GroupID != first[0].GroupID {
			t.Fatalf("job %d is in group %d, want the reply's %d", j.ID, j.GroupID, first[0].GroupID)
		}
	}
	if other[0].GroupID == first[0].GroupID {
		t.Fatal("another reply joined the first reply's group")
	}
}
