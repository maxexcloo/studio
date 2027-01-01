package queue_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A model Radiance refuses to load while other models hold the memory is sent again, waiting for
// memory meanwhile, and fails saying so once that has happened refusalTries times; a request
// Radiance can't serve fails at once.
func TestARefusedLoadWaitsForMemory(t *testing.T) {
	delay := *queue.RefusalDelay
	*queue.RefusalDelay = 10 * time.Millisecond
	t.Cleanup(func() { *queue.RefusalDelay = delay })
	for _, c := range []struct {
		name            string
		status, refuses int
		body            string
		sent            int32
		want, waits     string
	}{
		{"refused then loads", 500, 2, `{"error":{"message":"model 'image' could not be loaded","type":"server_error","code":"unsupported"}}`, 3, "", fleet.WaitingForMemory},
		{"refused throughout", 500, 99, `{"error":{"message":"model 'image' could not be loaded","type":"server_error","code":"unsupported"}}`, queue.RefusalTries + 1, radiance.LoadRefusal, fleet.WaitingForMemory},
		{"out of memory throughout", 503, 99, `{"error":{"message":"startup failed with out of memory","type":"server_error","code":"insufficient_memory"}}`, queue.RefusalTries + 1, "Not enough memory right now", fleet.WaitingForCard},
		{"invalid", 400, 99, `{"error":{"message":"size: must be one of 1024x1024","type":"invalid_request_error"}}`, 1, "This model doesn't make that size — try another size", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
				defer cancel()
				dir := t.TempDir()
				db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				hub := events.New()
				files, err := media.New(filepath.Join(dir, "studio"), db, hub)
				if err != nil {
					t.Fatal(err)
				}
				account, err := db.Accounts.Account(ctx, "a", "a")
				if err != nil {
					t.Fatal(err)
				}
				fake := radiancefake.New()
				var sent atomic.Int32
				var waiting atomic.Value
				server := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/v1/images/generations" {
						// The job is the database's first.
						if n := sent.Add(1); n > 1 {
							held, _ := db.Jobs.Job(ctx, account.ID, 1)
							waiting.Store(held.Waiting)
						}
						if int(sent.Load()) <= c.refuses {
							w.Header().Set("Content-Type", "application/json")
							w.WriteHeader(c.status)
							_, _ = w.Write([]byte(c.body))
							return
						}
					}
					fake.ServeHTTP(w, r)
				}))
				q := queue.New(ctx, db, files, hub, provider.Radiance(db, files, radiance.New("http://radiance", "").Via(server.Client().Transport), time.Millisecond))
				defer q.Wait()
				defer cancel()
				batch := []jobs.Job{{Kind: "image", Model: radiancefake.ImageModel, Request: []byte(`{"prompt":"a gum tree"}`)}}
				if err := q.AdmitBatch(ctx, account, batch, nil); err != nil {
					t.Fatal(err)
				}
				for {
					done, err := db.Jobs.Job(ctx, account.ID, batch[0].ID)
					if err != nil {
						t.Fatal(err)
					}
					if done.Status == "done" || done.Status == "failed" {
						if done.Error != c.want || sent.Load() != c.sent {
							t.Fatalf("%d requests and error %q, want %d and %q", sent.Load(), done.Error, c.sent, c.want)
						}
						break
					}
					if err := queue.Sleep(ctx, 10*time.Millisecond); err != nil {
						t.Fatal(err)
					}
				}
				if got, _ := waiting.Load().(string); got != c.waits {
					t.Errorf("while refused the job says %q, want %q", got, c.waits)
				}
			})
		})
	}
}
