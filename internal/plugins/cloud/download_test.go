package cloud

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A paid video whose download drops is downloaded again and never bought again, even when every
// download drops or is refused. Not parallel: it changes transientBackoff.
func TestADroppedCloudDownloadNeverBuysTheVideoAgain(t *testing.T) {
	backoff := transientBackoff
	t.Cleanup(func() { transientBackoff = backoff })
	transientBackoff = []time.Duration{0, 0}
	for name, test := range map[string]struct {
		drops, downloads int32
		refuses          bool
		status           string
	}{
		"once":    {1, 2, false, "done"},
		"every":   {99, 3, false, "failed"},
		"refused": {99, 1, true, "failed"},
	} {
		t.Run(name, func(t *testing.T) {
			var submits, downloads atomic.Int32
			var gateway *httptest.Server
			gateway = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodPost:
					submits.Add(1)
					fmt.Fprint(w, `{"request_id":"video-1"}`)
				case strings.HasSuffix(r.URL.Path, ".mp4"):
					if downloads.Add(1) <= test.drops {
						if test.refuses {
							w.WriteHeader(http.StatusForbidden)
							return
						}
						w.Header().Set("Content-Length", "1000")
						_, _ = io.WriteString(w, "cut short")
						return
					}
					http.ServeFile(w, r, "../../radiancefake/testdata/video.mp4")
				default:
					fmt.Fprintf(w, `{"status":"done","video":{"url":"%s/result.mp4"}}`, gateway.URL)
				}
			}))
			defer gateway.Close()
			client, err := remote.New(gateway.URL, "key", time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(t.Context())
			dir := t.TempDir()
			db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
			if err != nil {
				t.Fatal(err)
			}
			hub := events.New()
			files, err := media.New(filepath.Join(dir, "studio"), db, hub)
			if err != nil {
				t.Fatal(err)
			}
			q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"cloud.video": provider{&cloud{db: db, client: client}, "video"}})
			q.AutoRetry(time.Millisecond, 1)
			t.Cleanup(func() {
				cancel()
				q.Wait()
				db.Close()
			})
			account, err := db.SignIn(ctx, "fixture", "Fixture", true)
			if err != nil {
				t.Fatal(err)
			}
			job, err := q.Admit(ctx, account, store.Job{Kind: "video", Provider: store.ProviderCloud, Model: "grok-imagine-video-1.5", Request: []byte(`{"prompt":"a gum tree"}`)})
			if err != nil {
				t.Fatal(err)
			}
			for deadline := time.Now().Add(20 * time.Second); job.Status != "done" && job.Status != "failed"; time.Sleep(10 * time.Millisecond) {
				if job, err = db.Job(ctx, account.ID, job.ID); err != nil || time.Now().After(deadline) {
					t.Fatalf("the job never settled: %+v %v", job, err)
				}
			}
			// A retry would start within a millisecond.
			time.Sleep(200 * time.Millisecond)
			if submits.Load() != 1 || downloads.Load() != test.downloads || job.Status != test.status {
				t.Fatalf("%d submits and %d downloads ended %s (%s), want 1, %d and %s",
					submits.Load(), downloads.Load(), job.Status, job.Error, test.downloads, test.status)
			}
			if job.Status == "failed" && job.Error != "The finished result could not be downloaded from the cloud provider" {
				t.Errorf("the failure says %q", job.Error)
			}
		})
	}
}
