package cloud

import (
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A cloud video the provider took is bought again only once the provider says it failed. Not
// parallel: it changes videoPoll.
func TestATakenCloudVideoIsBoughtAgainOnlyOnceItFailed(t *testing.T) {
	poll := videoPoll
	t.Cleanup(func() { videoPoll = poll })
	videoPoll = time.Millisecond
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
			var submits atomic.Int32
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodPost {
					submits.Add(1)
					fmt.Fprint(w, test.submit)
					return
				}
				w.WriteHeader(test.status)
				fmt.Fprint(w, test.answer)
			}))
			defer gateway.Close()
			q, db, account, _ := cloudVideos(t, t.TempDir(), gateway.URL)
			job, err := q.Admit(t.Context(), account, store.Job{Kind: "video", Provider: store.ProviderCloud, Model: "grok-imagine-video-1.5", Request: []byte(`{"prompt":"a gum tree"}`)})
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
				jobs, err := db.ListJobs(t.Context(), account.ID, 0, math.MaxInt64, 1)
				if err != nil || len(jobs) != 1 {
					t.Fatalf("the retry's job: %+v %v", jobs, err)
				}
				job = settle(t, db, jobs[0])
			}
			if submits.Load() != test.submits || job.Status != "failed" || job.Error != test.error {
				t.Fatalf("%d submits ended %s (%q), want %d and failed (%q)", submits.Load(), job.Status, job.Error, test.submits, test.error)
			}
		})
	}
}
