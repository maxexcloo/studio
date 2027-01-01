package cloud

import (
	"context"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A cloud video the provider took is bought again only once the provider says it failed.
func TestATakenCloudVideoIsBoughtAgainOnlyOnceItFailed(t *testing.T) {
	t.Parallel()
	const (
		followed = `{"request_id":"video-1"}`
		refused  = "The cloud provider refused this request — check its settings"
		untold   = "The cloud provider took this video, but Studio could not follow it"
	)
	for name, test := range map[string]struct {
		submit  string
		status  int
		answer  string
		submits int32
		error   string
	}{
		"401":           {followed, 401, `{"error":"bad key"}`, 1, "The cloud provider refused Studio's credentials"},
		"402":           {followed, 402, `{"error":"payment required"}`, 1, radiance.BillingErrorMessage},
		"403":           {followed, 403, `{"error":"forbidden"}`, 1, refused},
		"403 billing":   {followed, 403, `{"error":"insufficient credits"}`, 1, radiance.BillingErrorMessage},
		"404":           {followed, 404, `{"error":"video content not found"}`, 1, refused},
		"expired":       {followed, 200, `{"status":"expired"}`, 1, "The cloud provider ran out of time on this video — try again"},
		"failed":        {followed, 200, `{"status":"failed"}`, 2, "The cloud provider could not finish this video — try again or switch models"},
		"no ID":         {`{}`, 200, ``, 1, untold},
		"unreadable ID": {`{"request_id":`, 200, ``, 1, untold},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				var submits atomic.Int32
				gateway := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.Method == http.MethodPost {
						submits.Add(1)
						fmt.Fprint(w, test.submit)
						return
					}
					w.WriteHeader(test.status)
					fmt.Fprint(w, test.answer)
				}))
				q, db, account, _ := cloudVideos(t, t.TempDir(), inMemory, gateway.Client().Transport, time.Minute)
				job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "video", Provider: provenance.ProviderCloud, Model: "grok-imagine-video-1.5", Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				job = settle(t, db, job)
				if test.submits == 1 {
					// A retry would start within a millisecond.
					time.Sleep(200 * time.Millisecond)
				} else {
					for deadline := time.Now().Add(20 * time.Second); submits.Load() < test.submits && time.Now().Before(deadline); {
						time.Sleep(10 * time.Millisecond)
					}
					// The retry is a job of its own, in the first one's place.
					jobs, err := db.Jobs.ListJobs(t.Context(), account.ID, 0, math.MaxInt64, 1)
					if err != nil || len(jobs) != 1 {
						t.Fatalf("the retry's job: %+v %v", jobs, err)
					}
					job = settle(t, db, jobs[0])
				}
				if submits.Load() != test.submits || job.Status != "failed" || job.Error != test.error {
					t.Fatalf("%d submits ended %s (%q), want %d and failed (%q)", submits.Load(), job.Status, job.Error, test.submits, test.error)
				}
			})
		})
	}
}

// A cloud image or video whose order was sent but never answered may have been bought, so it is never
// ordered again by itself; one the provider never heard, or answered with an error, is.
func TestACloudOrderThatLostItsConnectionStops(t *testing.T) {
	const lost = "Studio lost the connection while ordering this %s, so it may have been bought — check before trying again"
	for name, test := range map[string]struct {
		answer http.HandlerFunc
		orders int32
		error  string
	}{
		"dropped after sending":   {func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }, 1, lost},
		"timed out after sending": {func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }, 1, lost},
		"server error":            {func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusBadGateway) }, 2, radiance.GatewayErrorMessage},
		"never connected":         {nil, 0, "Studio could not reach the generator — try again in a moment"},
	} {
		for kind, model := range map[string]string{"image": "grok-imagine-image-2.0", "video": "grok-imagine-video-1.5"} {
			t.Run(kind+" "+name, func(t *testing.T) {
				t.Parallel()
				synctest.Test(t, func(t *testing.T) {
					want := strings.ReplaceAll(test.error, "%s", kind)
					var orders atomic.Int32
					gateway := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						orders.Add(1)
						_, _ = io.Copy(io.Discard, r.Body)
						test.answer(w, r)
					}))
					over := gateway.Client().Transport
					if test.answer == nil {
						over = &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
							return nil, &net.OpError{Op: "dial", Net: "tcp", Err: syscall.ECONNREFUSED}
						}}
					}
					q, db, account, _ := cloudVideos(t, t.TempDir(), inMemory, over, 500*time.Millisecond)
					first, err := q.Admit(t.Context(), account, jobs.Job{Kind: kind, Provider: provenance.ProviderCloud, Model: model, Request: []byte(`{"prompt":"a gum tree"}`)})
					if err != nil {
						t.Fatal(err)
					}
					job := settle(t, db, first)
					// A retry is a job of its own in the first one's place, and would start within a millisecond.
					wait := 20 * time.Second
					if test.error == lost {
						wait = 200 * time.Millisecond
					}
					retried := false
					for deadline := time.Now().Add(wait); !retried && time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
						jobs, err := db.Jobs.ListJobs(t.Context(), account.ID, 0, math.MaxInt64, 1)
						if err != nil {
							t.Fatal(err)
						}
						// The list can be read just as the retry takes the first job's place.
						if retried = len(jobs) == 1 && jobs[0].ID != first.ID; retried {
							job = settle(t, db, jobs[0])
						}
					}
					if retried == (test.error == lost) || orders.Load() != test.orders || job.Status != "failed" || job.Error != want || !job.Retryable {
						t.Fatalf("%d orders ended %s (%q), retried %v, want %d and failed (%q)", orders.Load(), job.Status, job.Error, retried, test.orders, want)
					}
				})
			})
		}
	}
}
