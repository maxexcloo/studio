package cloud

import (
	"context"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A cloud video Studio's restart cuts off is ordered again only where its order never left: one the
// provider heard stops, as it may have been bought, and one whose ID was saved is followed. It holds
// however Studio stopped: cut off, or after sending its unsent runs back to wait.
func TestARestartNeverOrdersACloudVideoTwice(t *testing.T) {
	const (
		lost    = "Studio lost the connection while ordering this video, so it may have been bought — check before trying again"
		expired = "The cloud provider ran out of time on this video — try again"
	)
	for name, test := range map[string]struct {
		// unreached never finishes connecting before the restart, and answered gives the order's ID.
		unreached, answered bool
		// ordered and id are what is saved as Studio stops.
		ordered bool
		id      string
		error   string
	}{
		"before it is sent":     {unreached: true, error: expired},
		"after it is sent":      {ordered: true, error: lost},
		"after its ID is saved": {answered: true, ordered: true, id: "video-1", error: expired},
	} {
		for _, requeued := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, requeued %v", name, requeued), func(t *testing.T) {
				t.Parallel()
				synctest.Test(t, func(t *testing.T) {
					var orders, polls atomic.Int32
					var db atomic.Pointer[store.Store]
					var restarted, unsaved atomic.Bool
					gateway := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if r.Method != http.MethodPost {
							polls.Add(1)
							if restarted.Load() {
								fmt.Fprint(w, `{"status":"expired"}`)
							} else {
								fmt.Fprint(w, `{"status":"pending"}`)
							}
							return
						}
						_, _ = io.Copy(io.Discard, r.Body)
						// The order is saved as sent before any provider can act on it.
						if saved, err := db.Load().Jobs.Ordered(r.Context(), 1); err != nil || !saved {
							unsaved.Store(true)
						}
						orders.Add(1)
						if test.answered || restarted.Load() {
							fmt.Fprint(w, `{"request_id":"video-1"}`)
							return
						}
						<-r.Context().Done()
					}))
					address, over := inMemory, gateway.Client().Transport
					var connecting atomic.Bool
					if test.unreached {
						// It takes the connection but never the TLS handshake, so no request leaves.
						address, over = "https://example.com", &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
							conn, silent := net.Pipe()
							t.Cleanup(func() { silent.Close() })
							connecting.Store(true)
							return conn, nil
						}}
					}
					dir := t.TempDir()
					q, first, account, stop := cloudVideos(t, dir, address, over, time.Minute)
					db.Store(first)
					job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "video", Provider: provenance.ProviderCloud, Model: "grok-imagine-video-1.5", Request: []byte(`{"prompt":"a gum tree"}`)})
					if err != nil {
						t.Fatal(err)
					}
					reached := func() bool {
						switch {
						case test.unreached:
							return connecting.Load()
						case test.answered:
							return polls.Load() > 0
						}
						return orders.Load() > 0
					}
					for deadline := time.Now().Add(20 * time.Second); !reached(); time.Sleep(5 * time.Millisecond) {
						if time.Now().After(deadline) {
							t.Fatal("the order never got as far as the restart")
						}
					}
					before, err := first.Jobs.Job(t.Context(), account.ID, job.ID)
					if err != nil {
						t.Fatal(err)
					}
					ordered, err := first.Jobs.Ordered(t.Context(), job.ID)
					if err != nil || ordered != test.ordered || before.Status != "running" || before.RadianceID != test.id {
						t.Fatalf("as Studio stops the job is %s with ID %q, ordered %v (%v), want running, %q and %v",
							before.Status, before.RadianceID, ordered, err, test.id, test.ordered)
					}
					stop()

					restarted.Store(true)
					q, second, account, _ := cloudVideos(t, dir, inMemory, gateway.Client().Transport, time.Minute)
					db.Store(second)
					q.AutoRetry(time.Millisecond, 1)
					if requeued {
						if err := q.Requeue(t.Context()); err != nil {
							t.Fatal(err)
						}
					}
					if err := q.Resume(); err != nil {
						t.Fatal(err)
					}
					after := settle(t, second, job)
					// A retry would start within a millisecond.
					time.Sleep(200 * time.Millisecond)
					jobs, err := second.Jobs.ListJobs(t.Context(), account.ID, 0, math.MaxInt64, 5)
					if err != nil || len(jobs) != 1 || jobs[0].ID != job.ID {
						t.Fatalf("the job ran again by itself: %+v %v", jobs, err)
					}
					if orders.Load() != 1 || unsaved.Load() || after.Status != "failed" || after.Error != test.error || !after.Retryable {
						t.Fatalf("%d orders (one unsaved: %v) ended %s (%q), a person can run it again %v, want 1 and failed (%q)",
							orders.Load(), unsaved.Load(), after.Status, after.Error, after.Retryable, test.error)
					}
				})
			})
		}
	}
}

// A cloud image is in the answer to its order, so one Studio's restart cuts off may have been bought
// and is never ordered again by itself, however Studio stopped.
func TestARestartNeverOrdersACloudImageTwice(t *testing.T) {
	for _, requeued := range []bool{false, true} {
		t.Run(fmt.Sprintf("requeued %v", requeued), func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				var orders atomic.Int32
				var db atomic.Pointer[store.Store]
				var unsaved atomic.Bool
				gateway := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					_, _ = io.Copy(io.Discard, r.Body)
					// The order is saved as sent before any provider can act on it.
					if saved, err := db.Load().Jobs.Ordered(r.Context(), 1); err != nil || !saved {
						unsaved.Store(true)
					}
					orders.Add(1)
					<-r.Context().Done()
				}))
				dir := t.TempDir()
				q, first, account, stop := cloudVideos(t, dir, inMemory, gateway.Client().Transport, time.Minute)
				db.Store(first)
				job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "image", Provider: provenance.ProviderCloud, Model: "grok-imagine-image-2.0", Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				for deadline := time.Now().Add(20 * time.Second); orders.Load() == 0; time.Sleep(5 * time.Millisecond) {
					if time.Now().After(deadline) {
						t.Fatal("the image was never ordered")
					}
				}
				stop()

				q, second, account, _ := cloudVideos(t, dir, inMemory, gateway.Client().Transport, time.Minute)
				db.Store(second)
				if requeued {
					if err := q.Requeue(t.Context()); err != nil {
						t.Fatal(err)
					}
				}
				if err := q.Resume(); err != nil {
					t.Fatal(err)
				}
				after := settle(t, second, job)
				// A retry would start within a millisecond.
				time.Sleep(200 * time.Millisecond)
				jobs, err := second.Jobs.ListJobs(t.Context(), account.ID, 0, math.MaxInt64, 5)
				if err != nil || len(jobs) != 1 || jobs[0].ID != job.ID {
					t.Fatalf("the job ran again by itself: %+v %v", jobs, err)
				}
				const lost = "Studio lost the connection while ordering this image, so it may have been bought — check before trying again"
				if orders.Load() != 1 || unsaved.Load() || after.Status != "failed" || after.Error != lost || !after.Retryable {
					t.Fatalf("%d orders (one unsaved: %v) ended %s (%q), a person can run it again %v, want 1 and failed (%q)",
						orders.Load(), unsaved.Load(), after.Status, after.Error, after.Retryable, lost)
				}
			})
		})
	}
}
