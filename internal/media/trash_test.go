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
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store"
)

func TestReapExpiredTrash(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hub := events.New()
	files, err := New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	files.thumbnail = func(_ context.Context, _, output string) error {
		return os.WriteFile(output, []byte("fixture thumb"), 0o600)
	}
	a, err := db.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := db.CreateJobBatch(ctx, []store.Job{{AccountID: a.ID, Kind: "image", Model: "fixture", Request: []byte("{}")}}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	j := jobs[0]
	j.Status = "running"
	if j, err = db.UpdateJob(ctx, j); err != nil {
		t.Fatal(err)
	}
	batch, err := files.NewBatch()
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Close()
	for _, value := range []string{"expired fixture", "recent fixture"} {
		if err := batch.Add(ctx, Input{
			Record: store.Media{Kind: "image", MIME: "image/png", Params: []byte("{}")},
			Body:   io.NopCloser(strings.NewReader(value)),
		}); err != nil {
			t.Fatal(err)
		}
	}
	j, err = files.Commit(ctx, j, batch)
	if err != nil {
		t.Fatal(err)
	}
	expired, err := db.Media(ctx, a.ID, j.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range j.ResultIDs {
		if err := files.Trash(ctx, a.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE media SET deleted_at = ? WHERE id = ?", time.Now().Add(-retention-time.Hour).UnixMilli(), expired.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	_, _, stream, _, unsubscribe := hub.Subscribe(a.ID, "fixture", "")
	defer unsubscribe()
	if err := files.reapExpired(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Media(ctx, a.ID, expired.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expired item was not purged: %v", err)
	}
	if f, err := files.Open(expired, false); !errors.Is(err, os.ErrNotExist) {
		f.Close()
		t.Fatalf("expired blob was not removed: %v", err)
	}
	if _, err := db.Media(ctx, a.ID, j.Results[1].ID); err != nil {
		t.Fatal("recent Trash was removed")
	}
	select {
	case ev := <-stream:
		if ev.Type != "media.purged" {
			t.Fatal(ev.Type)
		}
	default:
		t.Fatal("missing automatic purge event")
	}
}
