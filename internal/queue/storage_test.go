package queue_test

import (
	"database/sql"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// While Studio's storage can't be written a finished result is kept, waiting jobs wait for it and
// say so, and both go on by themselves once it can, each rendered once.
func TestAFinishedResultSurvivesAStorageFailure(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root writes to a read-only folder")
	}
	folders := filepath.Join(filepath.Dir(t.TempDir()), "*", "studio")
	chmod := func(mode os.FileMode) {
		found, _ := filepath.Glob(folders)
		for _, folder := range found {
			if err := os.Chmod(folder, mode); err != nil {
				t.Error(err)
			}
		}
	}
	fleet := &videoFleet{download: func(_ http.ResponseWriter, n int) bool {
		if n == 1 {
			chmod(0o500)
		}
		return false
	}}
	q, a := newVideoQueue(t, fleet)
	t.Cleanup(func() { chmod(0o700) })
	q.AutoRetry(time.Millisecond, 1)
	q.SetStoragePoll(5 * time.Millisecond)
	admit := func(model string) jobs.Job {
		job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: model, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	until := func(id int64, what string, met func(jobs.Job) bool) jobs.Job {
		t.Helper()
		var job jobs.Job
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
			var err error
			if job, err = q.Store().Jobs.Job(t.Context(), a.ID, id); err != nil {
				t.Fatal(err)
			}
			if met(job) {
				return job
			}
		}
		t.Fatalf("job %d never %s: %+v", id, what, job)
		return job
	}
	waits := func(status string) func(jobs.Job) bool {
		return func(job jobs.Job) bool { return job.Status == status && job.Waiting == queue.WaitingForStorage }
	}
	first := admit("first")
	until(first.ID, "waited for storage with its result", waits("running"))
	second := admit("another")
	until(second.ID, "waited for storage unsent", waits("queued"))
	fleet.mu.Lock()
	sent, deletes := len(fleet.sent), fleet.deletes
	fleet.mu.Unlock()
	if sent != 1 || deletes != 0 {
		t.Fatalf("with storage failing, %d videos were sent and %d deleted from Radiance, want 1 and 0", sent, deletes)
	}
	chmod(0o700)
	done := func(job jobs.Job) bool { return job.Status == "done" }
	first = until(first.ID, "finished", done)
	until(second.ID, "finished", done)
	if got := fleet.models(); len(got) != 2 || len(q.Paused()) != 0 {
		t.Fatalf("rendered %v with %d models paused, want each video once and none paused", got, len(q.Paused()))
	}
	item, err := q.Store().Items.Media(t.Context(), a.ID, first.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	var size int64
	for _, thumb := range []bool{false, true} {
		file, err := q.Files().Open(item, thumb)
		if err != nil {
			t.Fatal(err)
		}
		info, _ := file.Stat()
		file.Close()
		size += info.Size()
	}
	var counted int64
	if err := q.Store().Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT bytes FROM media WHERE id=?", item.ID).Scan(&counted)
	}); err != nil || counted != size {
		t.Errorf("the item counts %d bytes, want its file's and thumbnail's %d: %v", counted, size, err)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		fleet.mu.Lock()
		deletes = fleet.deletes
		fleet.mu.Unlock()
		if deletes == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d of 2 kept videos were deleted from Radiance", deletes)
		}
	}
}

// A result Studio couldn't store isn't its model's failure, though a cloud provider makes every
// failure to fetch a paid result permanent; a source it couldn't read isn't a storage failure.
func TestAnUnsavedResultIsNoFailureOfItsModel(t *testing.T) {
	t.Parallel()
	full := &os.PathError{Op: "write", Path: "result", Err: syscall.ENOSPC}
	for _, c := range []struct {
		err  error
		want bool
	}{
		{failures.Permanent{Err: failures.Unsaved{Err: full}}, true},
		{failures.Unsaved{Err: errors.New("no thumbnail")}, true},
		{full, true},
		{failures.Permanent{Err: failures.Reason{Text: "Studio could not read the image to upscale", Err: full}}, false},
	} {
		if got := failures.StorageFault(c.err); got != c.want || failures.Breaks(c.err) || !failures.Recurs(c.err) {
			t.Errorf("%#v is a storage failure: %v, want %v, and never the model's nor retried", c.err, got, c.want)
		}
	}
}
