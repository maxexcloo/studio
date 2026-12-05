package queue_test

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

type recorder struct {
	mu     sync.Mutex
	models []string
}

func (r *recorder) Run(_ context.Context, job store.Job, reporter *queue.Reporter) error {
	_, err := reporter.Submit(func(context.Context) (string, error) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.models = append(r.models, job.Model)
		return "", errors.New("recorded")
	})
	return err
}

func (*recorder) Cancel(context.Context, store.Job) error { return nil }

func TestUnpauseSubmitsInQueueOrder(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	provider := &recorder{}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Pause(ctx, account.ID, true); err != nil {
		t.Fatal(err)
	}
	var last store.Job
	for _, model := range []string{"first", "second", "third", "fourth"} {
		last, err = q.Create(ctx, store.Job{AccountID: account.ID, Kind: "image", Model: model, Request: []byte("{}")})
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := q.Move(ctx, account.ID, last.ID, -1); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Pause(ctx, account.ID, false); err != nil {
		t.Fatal(err)
	}
	q.Wait()
	provider.mu.Lock()
	defer provider.mu.Unlock()
	if want := []string{"fourth", "first", "second", "third"}; !slices.Equal(provider.models, want) {
		t.Fatalf("submitted %v, want %v", provider.models, want)
	}
}
