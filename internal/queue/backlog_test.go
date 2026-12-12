package queue_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestPoolBacklogRunsOnItsBacklogMember(t *testing.T) {
	var mu sync.Mutex
	var sent []string
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/v1/images/generations" {
			body, _ := io.ReadAll(r.Body)
			var request struct{ Model string }
			_ = json.Unmarshal(body, &request)
			mu.Lock()
			sent = append(sent, request.Model)
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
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
	q := queue.New(ctx, db, files, hub, queue.RadianceProviders(radiance.New(upstream.URL, ""), time.Millisecond))
	t.Cleanup(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	jobs := make([]store.Job, 3)
	for i := range jobs {
		jobs[i] = store.Job{Kind: "image", Model: radiancefake.PoolModel, Request: []byte(`{"prompt":"a gum tree"}`)}
	}
	if err := q.AdmitBatch(ctx, account, jobs, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for _, job := range jobs {
		for {
			done, err := db.Job(ctx, account.ID, job.ID)
			if err != nil {
				t.Fatal(err)
			}
			if done.Status == "done" {
				break
			}
			if done.Status == "failed" || time.Now().After(deadline) {
				t.Fatalf("job %d didn't finish: %s %s", job.ID, done.Status, done.Error)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	// The last job goes to the pool, which routes it to the member now resident.
	if want := []string{radiancefake.PoolFast, radiancefake.PoolFast, radiancefake.PoolModel}; !slices.Equal(sent, want) {
		t.Fatalf("the pool's backlog was sent to %v, want %v", sent, want)
	}
}
