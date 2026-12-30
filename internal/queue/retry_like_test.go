package queue_test

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"io"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Animating a picture likes it, but running a failed video again leaves a dislike given since.
func TestRetryingAVideoKeepsItsPicturesRating(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"video": &refusing{runs: map[string]int{}}})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	picture, err := files.Receive(ctx, io.NopCloser(&data), account.ID, "gum.png", provenance.Origin{})
	if err != nil {
		t.Fatal(err)
	}
	rated := func(want string) {
		t.Helper()
		if item, err := db.Items.Media(ctx, account.ID, picture.ID); err != nil || item.Verdict != want {
			t.Fatalf("the picture is rated %q, want %q: %v", item.Verdict, want, err)
		}
	}
	job, err := q.Admit(ctx, account, jobs.Job{Kind: "video", Model: "picky", Request: []byte(`{"prompt":"wind"}`), ParentID: &picture.ID, Action: "animate"})
	if err != nil {
		t.Fatal(err)
	}
	rated("star")
	for deadline := time.Now().Add(5 * time.Second); job.Status != "failed"; time.Sleep(10 * time.Millisecond) {
		if job, err = db.Jobs.Job(ctx, account.ID, job.ID); err != nil || time.Now().After(deadline) {
			t.Fatalf("the video is %s: %v", job.Status, err)
		}
	}
	dislike := "hide"
	if _, _, err := db.Items.Rate(ctx, account.ID, picture.ID, &dislike); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Retry(ctx, account, job.ID); err != nil {
		t.Fatal(err)
	}
	rated("hide")
}
