package store

import (
	"database/sql"
	"maps"
	"path/filepath"
	"slices"
	"testing"
)

// An upscale that finishes after its image was trashed or purged goes to Trash with it, so the
// reaper removes it rather than keeping a hidden copy for good.
func TestUpscaleOfTrashedImageGoesToTrash(t *testing.T) {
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
	upscale := func(trashed, purged bool) Media {
		t.Helper()
		var image, job int64
		err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
				VALUES (?,'image','a.png',64,64,0,'image/png','gum','m','{}','',0) RETURNING id`, a.ID).Scan(&image); err != nil {
				return err
			}
			return tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,parent_id,status,created_at,updated_at)
				VALUES (?,'upscale','imagesr','{}',?,'running',0,0) RETURNING id`, a.ID, image).Scan(&job)
		})
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case purged:
			if _, err := db.write.ExecContext(ctx, "DELETE FROM media WHERE id = ?", image); err != nil {
				t.Fatal(err)
			}
		case trashed:
			if _, err := db.TrashMedia(ctx, a.ID, image); err != nil {
				t.Fatal(err)
			}
		}
		done, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")},
			[]Media{{Kind: "image", Path: "b.png", Width: 128, Height: 128, MIME: "image/png", Params: []byte("{}")}})
		if err != nil {
			t.Fatal(err)
		}
		copy, err := db.Media(ctx, a.ID, done.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		return copy
	}
	if copy := upscale(false, false); copy.DeletedAt != nil {
		t.Fatalf("an upscale of a kept image went to Trash: %+v", copy)
	}
	if copy := upscale(true, false); copy.DeletedAt == nil {
		t.Fatal("an upscale of a trashed image stayed out of Trash")
	}
	if copy := upscale(false, true); copy.DeletedAt == nil {
		t.Fatal("an upscale of a purged image stayed out of Trash")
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
		if err := db.write.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
			VALUES (?,'image','a.png',1,1,0,'image/png','','m','{}','',0) RETURNING id`, a.ID).Scan(&id); err != nil {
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
