package cloud

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A cloud video still rendering is followed, over a restart too, and never bought again once
// Studio stops following it. Not parallel: it changes videoWait and videoPoll.
func TestASlowCloudVideoIsNeverBoughtAgain(t *testing.T) {
	if videoWait != 3*time.Hour {
		t.Errorf("a cloud video is followed for %s, want 3 hours", videoWait)
	}
	wait, poll := videoWait, videoPoll
	t.Cleanup(func() { videoWait, videoPoll = wait, poll })
	videoPoll = time.Millisecond
	for name, test := range map[string]struct {
		wait          time.Duration
		restart       bool
		answer        string
		status, error string
	}{
		"slow":           {time.Hour, false, "done", "done", ""},
		"restarted":      {time.Hour, true, "done", "done", ""},
		"never finishes": {100 * time.Millisecond, false, "processing", "failed", "The cloud provider took too long to finish this video"},
		"unknown status": {time.Hour, false, "resting", "failed", "The cloud provider sent a video status Studio doesn't know"},
	} {
		t.Run(name, func(t *testing.T) {
			videoWait = test.wait
			var submits, polls atomic.Int32
			var ready atomic.Bool
			var gateway *httptest.Server
			gateway = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodPost:
					submits.Add(1)
					fmt.Fprint(w, `{"request_id":"video-1"}`)
				case strings.HasSuffix(r.URL.Path, ".mp4"):
					http.ServeFile(w, r, "../../radiancefake/testdata/video.mp4")
				case r.URL.Path != "/v1/videos/video-1":
					http.NotFound(w, r)
				default:
					polls.Add(1)
					status := "processing"
					if ready.Load() {
						status = test.answer
					}
					fmt.Fprintf(w, `{"status":%q,"video":{"url":"%s/result.mp4"}}`, status, gateway.URL)
				}
			}))
			defer gateway.Close()
			dir := t.TempDir()
			q, db, account, stop := cloudVideos(t, dir, gateway.URL, time.Minute)
			job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "video", Provider: provenance.ProviderCloud, Model: "grok-imagine-video-1.5", Request: []byte(`{"prompt":"a gum tree"}`)})
			if err != nil {
				t.Fatal(err)
			}
			for deadline := time.Now().Add(20 * time.Second); polls.Load() < 5; time.Sleep(time.Millisecond) {
				if time.Now().After(deadline) {
					t.Fatal("the video was never followed")
				}
			}
			if test.restart {
				stop()
				q, db, _, _ = cloudVideos(t, dir, gateway.URL, time.Minute)
				if err := q.Resume(); err != nil {
					t.Fatal(err)
				}
			}
			ready.Store(true)
			job = settle(t, db, job)
			// A retry would start within a millisecond.
			time.Sleep(200 * time.Millisecond)
			if submits.Load() != 1 || job.Status != test.status || job.Error != test.error {
				t.Fatalf("%d submits ended %s (%q), want 1 and %s (%q)", submits.Load(), job.Status, job.Error, test.status, test.error)
			}
		})
	}
}
