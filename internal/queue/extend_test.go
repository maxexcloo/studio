package queue_test

import (
	"bytes"
	"context"
	"io"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// clipProvider returns a file as a video job's result.
type clipProvider struct{ clip []byte }

func (p *clipProvider) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	reporter.Submitted()
	return reporter.Save(ctx, media.Input{Body: io.NopCloser(bytes.NewReader(p.clip)), Record: items.Media{
		AccountID: job.AccountID, Kind: "video", MIME: "video/mp4", Width: 32, Height: 18, Duration: 1}})
}

func (*clipProvider) Cancel(context.Context, jobs.Job) error { return nil }

// An extension is saved as one video with the clip it continues, less the frame they share; one
// that can't be joined fails its job and saves nothing.
func TestExtensionJoinsItsClip(t *testing.T) {
	t.Parallel()
	// The fixture clip is one second of 8 frames.
	clip, err := os.ReadFile("../radiancefake/testdata/video.mp4")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	account, err := db.Accounts.Account(t.Context(), "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	source, err := files.Receive(t.Context(), io.NopCloser(bytes.NewReader(clip)), account.ID, "clip.mp4", provenance.Origin{})
	if err != nil {
		t.Fatal(err)
	}
	provider := &clipProvider{clip: clip}
	q := queue.New(t.Context(), db, files, hub, map[string]queue.Provider{"video": provider})
	defer q.Wait()
	extend := func() jobs.Job {
		t.Helper()
		job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "video", Model: "fixture-video", Request: []byte(`{"prompt":"the water runs on"}`),
			ParentID: &source.ID, Action: "extend"})
		if err != nil {
			t.Fatal(err)
		}
		for range 1000 {
			if job, err = db.Jobs.Job(t.Context(), account.ID, job.ID); err != nil {
				t.Fatal(err)
			}
			if job.Status == "done" || job.Status == "failed" {
				return job
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("job %d didn't settle", job.ID)
		return job
	}

	job := extend()
	if job.Status != "done" || len(job.Results) != 1 {
		t.Fatalf("the extension is %s (%q) with %d results", job.Status, job.Error, len(job.Results))
	}
	joined, err := db.Items.Media(t.Context(), account.ID, job.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if joined.Action != "extend" || joined.ParentID == nil || *joined.ParentID != source.ID || joined.Width != 32 || joined.Height != 18 ||
		math.Abs(joined.Duration-15.0/8) > 0.05 {
		t.Fatalf("the joined video: %+v", joined)
	}

	provider.clip = []byte("not a video")
	job = extend()
	if job.Status != "failed" || job.Error != media.ErrJoin.Error() || job.Temporary || len(job.Results) != 0 {
		t.Fatalf("an extension that can't be joined is %s (%q), temporary %v, with %d results", job.Status, job.Error, job.Temporary, len(job.Results))
	}
}
