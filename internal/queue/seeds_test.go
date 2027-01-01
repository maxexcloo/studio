package queue_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Images sent in several requests go on from the job's seed, whatever its size, so no two are the same
// picture; a random seed stays random in each.
func TestEachBatchOfImagesTakesTheNextSeeds(t *testing.T) {
	t.Parallel()
	for seed, want := range map[string][]string{
		"7":                    {"7", "9", "11"},
		"9223372036854775807":  {"9223372036854775807", "9223372036854775809", "9223372036854775811"},
		"18446744073709551615": {"18446744073709551615", "1", "3"},
		"-1":                   {"-1", "-1", "-1"},
	} {
		t.Run(seed, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				var sent []string
				fake := radiancefake.New()
				server := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch r.URL.Path {
					case "/v1/models":
						_, _ = fmt.Fprintf(w, `{"data":[{"id":%q,"object":"model","state":"resident","capabilities":{"image_generation":true,"image_max_batch":2}}]}`, radiancefake.ImageModel)
						return
					case "/v1/images/generations":
						var request map[string]json.RawMessage
						_ = json.NewDecoder(r.Body).Decode(&request)
						sent = append(sent, string(request["seed"]))
						// The fake takes no random seed.
						delete(request, "seed")
						body, _ := json.Marshal(request)
						r.Body, r.ContentLength = io.NopCloser(bytes.NewReader(body)), int64(len(body))
					}
					fake.ServeHTTP(w, r)
				}))
				ctx, cancel := context.WithCancel(t.Context())
				dir := t.TempDir()
				db := testsqlite.OpenStoreAt(t, filepath.Join(dir, "studio.db"))
				hub := events.New()
				files, err := media.New(filepath.Join(dir, "studio"), db, hub)
				if err != nil {
					t.Fatal(err)
				}
				q := queue.New(ctx, db, files, hub, provider.Radiance(db, files, radiance.New("http://radiance", "").Via(server.Client().Transport), time.Millisecond))
				t.Cleanup(func() {
					cancel()
					q.Wait()
				})
				a, err := db.Accounts.Account(ctx, "a", "a")
				if err != nil {
					t.Fatal(err)
				}
				job, err := q.Admit(ctx, a, jobs.Job{Kind: "image", Model: radiancefake.ImageModel, Request: []byte(`{"prompt":"a gum tree","n":5,"seed":` + seed + `}`)})
				if err != nil {
					t.Fatal(err)
				}
				if done, _ := last(t, q, a, job); done.Status != "done" || len(done.Results) != 5 || !slices.Equal(sent, want) {
					t.Errorf("%s (%q) with %d results, sent seeds %v, want %v", done.Status, done.Error, len(done.Results), sent, want)
				}
			})
		})
	}
}
