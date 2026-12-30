package media

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestDeleteRemovesItemAndFile(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hub := events.New()
	files, err := New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	files.thumbnail = func(_ context.Context, _, output string) error {
		return os.WriteFile(output, []byte("fixture thumb"), 0o600)
	}
	a, err := db.Accounts.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := db.Jobs.CreateJobBatch(ctx, []jobs.Job{{AccountID: a.ID, Kind: "image", Model: "fixture", Request: []byte("{}")}}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	j := jobs[0]
	j.Status = "running"
	if j, err = db.Jobs.UpdateJob(ctx, j); err != nil {
		t.Fatal(err)
	}
	batch, err := files.NewBatch()
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Close()
	for _, value := range []string{"deleted fixture", "kept fixture"} {
		if err := batch.Add(ctx, Input{
			Record: items.Media{Kind: "image", MIME: "image/png"},
			Body:   io.NopCloser(strings.NewReader(value)),
		}); err != nil {
			t.Fatal(err)
		}
	}
	j, err = files.Commit(ctx, j, batch)
	if err != nil {
		t.Fatal(err)
	}
	deleted, err := db.Items.Media(ctx, a.ID, j.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	_, _, stream, _, unsubscribe := hub.Subscribe(a.ID, "fixture", "")
	defer unsubscribe()
	if err := files.Delete(ctx, a.ID, deleted.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Items.Media(ctx, a.ID, deleted.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("deleted item was kept: %v", err)
	}
	if f, err := files.Open(deleted, false); !errors.Is(err, os.ErrNotExist) {
		f.Close()
		t.Fatalf("deleted blob was kept: %v", err)
	}
	if _, err := db.Items.Media(ctx, a.ID, j.Results[1].ID); err != nil {
		t.Fatal("the other item was removed")
	}
	select {
	case ev := <-stream:
		if ev.Type != "media.deleted" {
			t.Fatal(ev.Type)
		}
	default:
		t.Fatal("missing delete event")
	}
}
