package queue

import (
	"context"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// oneFails fails every run on "first" and records the model of each run.
type oneFails struct {
	mu   *sync.Mutex
	runs *[]string
}

func (f oneFails) Run(_ context.Context, job store.Job, reporter *Reporter) error {
	_, err := reporter.Submit(func(context.Context) (string, error) {
		f.mu.Lock()
		defer f.mu.Unlock()
		*f.runs = append(*f.runs, job.Model)
		if job.Model == "first" {
			return "", &radiance.HTTPError{Status: 500, Message: "the run failed"}
		}
		return "", nil
	})
	return err
}

func (oneFails) Cancel(context.Context, store.Job) error { return nil }

func (oneFails) fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	card := func(id, name, family string) radiance.Model {
		m := radiance.Model{ID: id}
		m.Metadata.Name, m.Metadata.FamilyName, m.Capabilities.Image = name, family, true
		return m
	}
	// "another" sorts first, so only its family keeps it from being chosen.
	return radiance.Fleet{}, map[string]radiance.Model{"first": card("first", "First", "gum"), "another": card("another", "Another", "wattle"),
		"sibling": card("sibling", "Sibling", "gum")}, nil
}

func TestAJobWhoseRetriesAreSpentSwitchesToAModelOfItsFamily(t *testing.T) {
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
	var mu sync.Mutex
	var runs []string
	var said string
	hub.Observe("job.queued", func(_ int64, v any) {
		mu.Lock()
		said = v.(store.Job).Fallback
		mu.Unlock()
	})
	q := New(ctx, db, files, hub, map[string]Provider{"image": oneFails{&mu, &runs}})
	q.AutoRetry(10*time.Millisecond, 1)
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Admit(ctx, account, store.Job{Kind: "image", Model: "first", Request: []byte(`{"prompt":"a gum tree","num_inference_steps":4}`)}); err != nil {
		t.Fatal(err)
	}
	want := []string{"first", "first", "sibling"}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		mu.Lock()
		got := slices.Clone(runs)
		mu.Unlock()
		if slices.Equal(got, want) {
			break
		}
		if time.Now().After(deadline) || len(got) > len(want) {
			t.Fatalf("ran on %v, want %v", got, want)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if said != "Switched to Sibling" {
		t.Fatalf("the switched job says %q, want that it switched to Sibling", said)
	}
	if !IsSwitched(store.Job{Fallback: said}) || IsSwitched(store.Job{Fallback: "Cloud limit reached, so it ran locally"}) {
		t.Fatal("only a switch between Radiance models counts as switched")
	}
}
