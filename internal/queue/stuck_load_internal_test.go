package queue

import (
	"context"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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
func (p pipes) Close() error   { close(p.done); return nil }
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

// Dream's images ask for no previews, so they count as started before their model has loaded, and
// are withdrawn all the same once it keeps failing to. Not parallel, as it swaps the default
// transport the client copies.
func TestARunWhoseModelCannotLoadIsWithdrawnWithOrWithoutPreviews(t *testing.T) {
	for _, origin := range []string{store.OriginComposer, "dream"} {
		t.Run(origin, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				wire := pipes{make(chan net.Conn), make(chan struct{})}
				server := &http.Server{Handler: http.HandlerFunc(failingLoad)}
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
				q := New(ctx, db, files, hub, RadianceProviders(client, time.Second))
				defer func() {
					cancel()
					q.Wait()
					_ = server.Close()
					db.Close()
				}()
				account, err := db.Account(ctx, "fixture", "Fixture")
				if err != nil {
					t.Fatal(err)
				}
				job, err := q.Admit(ctx, account, store.Job{Kind: "image", Model: "m", Origin: origin, Request: []byte(`{"prompt":"a gum tree"}`)})
				if err != nil {
					t.Fatal(err)
				}
				time.Sleep((LoadFailLimit + 1) * HoldPoll)
				synctest.Wait()
				got, err := db.Job(ctx, account.ID, job.ID)
				if err != nil || got.Status != "failed" || got.Error != "The model failed to load" {
					t.Fatalf("the run is %s, %q: %v", got.Status, got.Error, err)
				}
			})
		})
	}
}
