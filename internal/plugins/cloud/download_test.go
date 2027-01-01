package cloud

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A paid video whose download drops is downloaded again and never bought again, even when every
// download drops or is refused.
func TestADroppedCloudDownloadNeverBuysTheVideoAgain(t *testing.T) {
	t.Parallel()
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
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				var submits, downloads atomic.Int32
				var gateway *httptest.Server
				gateway = httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
				q, db, account, _ := cloudVideos(t, t.TempDir(), inMemory, gateway.Client().Transport, time.Minute)
				job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "video", Provider: provenance.ProviderCloud, Model: "grok-imagine-video-1.5", Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				job = settle(t, db, job)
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
		})
	}
}

// inMemory is the address an httptest.NewTestServer gives, which only its client's transport reaches.
const inMemory = "http://example.com"

// cloudVideos opens Studio's queue in dir with the cloud videos of a gateway reached through over, retrying a
// failed job at once and giving up on a request after timeout, and returns what stops it as a restart does.
func cloudVideos(t *testing.T, dir, gateway string, over http.RoundTripper, timeout time.Duration) (*queue.Queue, *store.Store, accounts.Account, func()) {
	t.Helper()
	client, err := remote.New(gateway, "key", timeout)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	c := &cloud{db: db, client: client.Via(over)}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"cloud.image": provider{c, "image"}, "cloud.video": provider{c, "video"}})
	q.AutoRetry(time.Millisecond, 1)
	stop := sync.OnceFunc(func() {
		cancel()
		q.Wait()
		db.Close()
	})
	t.Cleanup(stop)
	account, err := db.Accounts.SignIn(ctx, "fixture", "Fixture", true)
	if err != nil {
		t.Fatal(err)
	}
	return q, db, account, stop
}

// settle waits for a job to finish or fail.
func settle(t *testing.T, db *store.Store, job jobs.Job) jobs.Job {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		now, err := db.Jobs.Job(t.Context(), job.AccountID, job.ID)
		if err != nil || time.Now().After(deadline) {
			t.Fatalf("the job never settled: %+v %v", now, err)
		}
		if now.Status == "done" || now.Status == "failed" {
			return now
		}
	}
}
