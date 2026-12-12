package queue_test

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// held runs each job until the test finishes its model's run, reporting each start.
type held struct {
	started chan store.Job
	finish  map[string]chan struct{}
}

func (h held) Run(ctx context.Context, job store.Job, _ *queue.Reporter) error {
	h.started <- job
	select {
	case <-h.finish[job.Model]:
	case <-ctx.Done():
	}
	return errors.New("finished")
}

func (held) Cancel(context.Context, store.Job) error { return nil }

func TestRadianceRunsOneRequestPerModelOwnWorkFirst(t *testing.T) {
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
	provider := held{started: make(chan store.Job, 8), finish: map[string]chan struct{}{"shared": make(chan struct{}), "other": make(chan struct{})}}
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
	admit := func(model, origin string) store.Job {
		job, err := q.Admit(ctx, account, store.Job{Kind: "image", Model: model, Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	next := func() store.Job {
		select {
		case job := <-provider.started:
			return job
		case <-time.After(10 * time.Second):
			t.Fatal("no job started")
			return store.Job{}
		}
	}
	idle := func() {
		select {
		case job := <-provider.started:
			t.Fatalf("job %d started while its model was busy", job.ID)
		case <-time.After(50 * time.Millisecond):
		}
	}
	first := admit("shared", "")
	if next().ID != first.ID {
		t.Fatal("the first job should start at once")
	}
	dream := admit("shared", "dream")
	own := admit("shared", "")
	idle()
	other := admit("other", "dream")
	if next().ID != other.ID {
		t.Fatal("a job on another model should start beside the busy one")
	}
	provider.finish["shared"] <- struct{}{}
	if got := next(); got.ID != own.ID {
		t.Fatalf("job %d started next, want the own job %d ahead of Dream's", got.ID, own.ID)
	}
	idle()
	provider.finish["shared"] <- struct{}{}
	if got := next(); got.ID != dream.ID {
		t.Fatalf("job %d started next, want Dream's %d", got.ID, dream.ID)
	}
}

func TestSlowRewriteLeavesTheModelToReadyWork(t *testing.T) {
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
	provider := held{started: make(chan store.Job, 8), finish: map[string]chan struct{}{"shared": make(chan struct{})}}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"image": provider})
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	rewritten := make(chan struct{})
	q.SetExpand(func(ctx context.Context, _ store.Account, _ *store.Job, params map[string]json.RawMessage) error {
		if string(params["prompt"]) != `"a slow gum tree"` {
			return nil
		}
		select {
		case <-rewritten:
		case <-ctx.Done():
		}
		params["prompt"] = json.RawMessage(`"a rewritten gum tree"`)
		return nil
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	admit := func(prompt string) store.Job {
		job, err := q.Admit(ctx, account, store.Job{Kind: "image", Model: "shared", Request: []byte(`{"prompt":"` + prompt + `"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	next := func() store.Job {
		select {
		case job := <-provider.started:
			return job
		case <-time.After(10 * time.Second):
			t.Fatal("no job started")
			return store.Job{}
		}
	}
	slow := admit("a slow gum tree")
	ready := admit("a gum tree")
	if got := next(); got.ID != ready.ID {
		t.Fatalf("job %d started, want job %d while the first is still being rewritten", got.ID, ready.ID)
	}
	close(rewritten)
	select {
	case job := <-provider.started:
		t.Fatalf("job %d started while its model was busy", job.ID)
	case <-time.After(50 * time.Millisecond):
	}
	provider.finish["shared"] <- struct{}{}
	got := next()
	if got.ID != slow.ID || !strings.Contains(string(got.Request), "a rewritten gum tree") {
		t.Fatalf("job %d started with %s, want job %d rewritten", got.ID, got.Request, slow.ID)
	}
}
