package queue_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"slices"
	"sync"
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
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// pipes is a listener whose connections are in memory, so a test's clock can pass while they wait.
type pipes struct {
	conns chan net.Conn
	done  chan struct{}
}

func (p pipes) Accept() (net.Conn, error) {
	select {
	case c := <-p.conns:
		return c, nil
	case <-p.done:
		return nil, net.ErrClosed
	}
}

func (p pipes) Close() error { close(p.done); return nil }

func (p pipes) Addr() net.Addr { return &net.TCPAddr{} }

func (p pipes) dial(ctx context.Context, _, _ string) (net.Conn, error) {
	ours, theirs := net.Pipe()
	select {
	case p.conns <- theirs:
		return ours, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// failingLoad accepts an image request, then says it is loading a model whose load keeps failing.
func failingLoad(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/v1/models":
		_, _ = io.WriteString(w, `{"data":[{"id":"m","capabilities":{"image_generation":true}}]}`)
	case "/admin/fleet":
		_, _ = io.WriteString(w, `{"models":[{"id":"m","state":"failed","error_code":"load_failed","waiting":1}]}`)
	case "/v1/images/generations":
		// The server notices a caller leaving only once it has read what they sent.
		_, _ = io.Copy(io.Discard, r.Body)
		_, _ = io.WriteString(w, ": loading model m\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	default:
		_, _ = io.WriteString(w, `{}`)
	}
}

// pipedQueue is a queue whose Radiance is handler, reached in memory. Its test can't be parallel,
// as it swaps the default transport the client copies.
func pipedQueue(t *testing.T, handler http.Handler) (*queue.Queue, *store.Store, accounts.Account) {
	t.Helper()
	wire := pipes{make(chan net.Conn), make(chan struct{})}
	server := &http.Server{Handler: handler}
	go func() { _ = server.Serve(wire) }()
	original := http.DefaultTransport
	http.DefaultTransport = &http.Transport{DialContext: wire.dial, DisableKeepAlives: true}
	client := radiance.New("http://radiance", "")
	http.DefaultTransport = original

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
	q := queue.New(ctx, db, files, hub, provider.Radiance(db, files, client, time.Second))
	t.Cleanup(func() {
		cancel()
		q.Wait()
		_ = server.Close()
		db.Close()
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	return q, db, account
}

// Dream's images ask for no previews, so they count as started before their model has loaded, and
// are withdrawn all the same once it keeps failing to.
func TestARunWhoseModelCannotLoadIsWithdrawnWithOrWithoutPreviews(t *testing.T) {
	for _, origin := range []string{provenance.OriginComposer, "dream"} {
		t.Run(origin, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				q, db, account := pipedQueue(t, http.HandlerFunc(failingLoad))
				job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "image", Model: "m", Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				time.Sleep((fleet.LoadFailLimit + 1) * fleet.HoldPoll)
				synctest.Wait()
				got, err := db.Jobs.Job(t.Context(), account.ID, job.ID)
				if err != nil || got.Status != "failed" || got.Error != "The model failed to load" {
					t.Fatalf("the run is %s, %q: %v", got.Status, got.Error, err)
				}
			})
		})
	}
}

// A run whose model finds no room on a graphics card waits, saying so, past the five minutes another
// app's idle model keeps the card, then runs on the model asked for, which it doesn't count
// against. Another model's work runs meanwhile.
func TestARunWaitsForAGraphicsCardToFree(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var mu sync.Mutex
				free, sent, took := false, 0, map[string]bool{}
				q, db, account := pipedQueue(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch r.URL.Path {
					case "/v1/models":
						_, _ = fmt.Fprintf(w, `{"data":[{"id":"m","capabilities":{"%[1]s_generation":true}},{"id":"other","capabilities":{"%[1]s_generation":true}}]}`, kind)
					case "/admin/fleet":
						_, _ = io.WriteString(w, `{"models":[{"id":"m","state":"failed","error_code":"insufficient_memory"},{"id":"other","state":"cold"},{"id":"app","state":"resident","vram_bytes_by_card":{"0":4096}}]}`)
					case "/v1/images/generations", "/v1/videos":
						var request struct{ Model string }
						_ = json.NewDecoder(r.Body).Decode(&request)
						_, _ = io.Copy(io.Discard, r.Body)
						mu.Lock()
						if request.Model == "m" {
							sent++
						}
						takes := free || request.Model == "other"
						took[request.Model] = took[request.Model] || takes
						mu.Unlock()
						if takes && kind == "video" {
							_, _ = io.WriteString(w, `{"id":"v","status":"queued"}`)
							return
						}
						<-r.Context().Done()
					default:
						_, _ = io.WriteString(w, `{"id":"v","status":"in_progress"}`)
					}
				}))
				q.AutoRetry(time.Second, 1)
				admit := func(model string) jobs.Job {
					job, err := q.Admit(t.Context(), account, jobs.Job{Kind: kind, Model: model, Request: []byte(`{"prompt":"a gum tree"}`)})
					if err != nil {
						t.Fatal(err)
					}
					return job
				}
				job := admit("m")
				time.Sleep(time.Second)
				admit("other")
				time.Sleep(5 * time.Minute)
				synctest.Wait()
				got, err := db.Jobs.Job(t.Context(), account.ID, job.ID)
				if err != nil || got.Status == "failed" || got.Waiting != fleet.WaitingForCard {
					t.Fatalf("after five minutes the run is %s, %q: %v", got.Status, got.Waiting, err)
				}
				mu.Lock()
				if free = true; !took["other"] || sent > queue.RefusalTries {
					t.Errorf("the other model's run went: %v; this one was sent %d times", took["other"], sent)
				}
				mu.Unlock()
				time.Sleep(*queue.RefusalDelay << (queue.RefusalTries - 1))
				synctest.Wait()
				mu.Lock()
				defer mu.Unlock()
				if got, err = db.Jobs.Job(t.Context(), account.ID, job.ID); err != nil || got.Status == "failed" || !took["m"] {
					t.Errorf("once the card is free the run is %s, sent on: %v: %v", got.Status, took["m"], err)
				}
				if failures := q.Streak("m"); failures != 0 {
					t.Errorf("the model counts %d failures", failures)
				}
			})
		})
	}
}

// brokenPool is a pool whose two-card member finds no memory on idle cards, serving anything the
// one-card member is asked for; asked hears each request's model.
func brokenPool(asked func(string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = io.WriteString(w, `{"data":[{"id":"krea","virtual":true,"pool":["krea-1card","krea-fast"],"capabilities":{"image_generation":true}},`+
				`{"id":"krea-1card","capabilities":{"image_generation":true}},{"id":"krea-fast","capabilities":{"image_generation":true}}]}`)
		case "/admin/fleet":
			_, _ = io.WriteString(w, `{"cards":[{"card":0},{"card":1}],"models":[{"id":"krea-1card","state":"cold","tp":1},`+
				`{"id":"krea-fast","state":"failed","tp":2,"error_code":"insufficient_memory","error":"vram ceiling below the model"}]}`)
		case "/v1/images/generations":
			var request struct{ Model string }
			_ = json.NewDecoder(r.Body).Decode(&request)
			_, _ = io.Copy(io.Discard, r.Body)
			asked(request.Model)
			<-r.Context().Done()
		default:
			_, _ = io.WriteString(w, `{}`)
		}
	}
}

// A load that finds no memory on idle cards fails as soon as Studio withdraws it, saying the model
// failed to load, rather than being sent again for ten minutes as if another model held the cards.
func TestALoadThatFailsOnIdleCardsIsNotSentAgain(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var sent atomic.Int32
				q, db, account := pipedQueue(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch r.URL.Path {
					case "/v1/models":
						_, _ = fmt.Fprintf(w, `{"data":[{"id":"m","capabilities":{"%s_generation":true}}]}`, kind)
					case "/admin/fleet":
						_, _ = io.WriteString(w, `{"cards":[{"card":0}],"models":[{"id":"m","state":"failed","error_code":"insufficient_memory"},{"id":"idle","state":"parked"}]}`)
					case "/v1/images/generations", "/v1/videos":
						sent.Add(1)
						_, _ = io.Copy(io.Discard, r.Body)
						<-r.Context().Done()
					default:
						_, _ = io.WriteString(w, `{}`)
					}
				}))
				job, err := q.Admit(t.Context(), account, jobs.Job{Kind: kind, Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				time.Sleep((fleet.LoadFailLimit + 1) * fleet.HoldPoll)
				synctest.Wait()
				got, err := db.Jobs.Job(t.Context(), account.ID, job.ID)
				if err != nil || got.Status != "failed" || got.Error != radiance.LoadFailure("load_failed") || sent.Load() != 1 {
					t.Fatalf("the run is %s, %q, sent %d times: %v", got.Status, got.Error, sent.Load(), err)
				}
			})
		})
	}
}

// A job whose pool member can't load goes on to the working one without failing, and only the broken
// member is paused; the next job never asks for it.
func TestAJobLeavesAPoolMemberThatCannotLoad(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var mu sync.Mutex
		var asked []string
		q, db, account := pipedQueue(t, brokenPool(func(model string) {
			mu.Lock()
			asked = append(asked, model)
			mu.Unlock()
		}))
		q.SetBreaker(queue.Breaker{After: 5, For: time.Hour})
		// The member was found failed long enough ago to be tried again.
		q.RestMember("krea-fast")
		admit := func() jobs.Job {
			job, err := q.Admit(t.Context(), account, jobs.Job{Kind: "image", Model: "krea", Origin: provenance.OriginComposer, Request: []byte(`{"prompt":"a gum tree"}`)})
			if err != nil {
				t.Fatal(err)
			}
			return job
		}
		job := admit()
		time.Sleep((fleet.LoadFailLimit + 1) * fleet.HoldPoll)
		synctest.Wait()
		got, err := db.Jobs.Job(t.Context(), account.ID, job.ID)
		if err != nil || got.Status == "failed" {
			t.Fatalf("the job is %s, %q: %v", got.Status, got.Error, err)
		}
		mu.Lock()
		if !slices.Equal(asked, []string{"krea-fast", "krea-1card"}) {
			t.Fatalf("Radiance was asked for %v", asked)
		}
		mu.Unlock()
		if paused := q.Paused(); len(paused) != 1 || paused[0].Model != "krea-fast" {
			t.Fatalf("paused %+v, want only the broken member", paused)
		}
		if member := q.Member(admit()); member != "krea-1card" {
			t.Fatalf("the next job names %q", member)
		}
		if err := q.ResumeModel(t.Context(), "krea"); err != nil || len(q.Paused()) != 0 {
			t.Fatalf("after resuming the pool, paused %+v: %v", q.Paused(), err)
		}
	})
}
