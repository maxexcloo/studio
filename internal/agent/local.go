package agent

import (
	"context"
	"crypto/rand"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"time"
)

// Start runs the agent inside the calling process on a loopback port with a key of its own, for a
// Studio on Radiance's computer, and answers a client for it. It stops when ctx ends.
func Start(ctx context.Context, cfg Config) (*Client, error) {
	cfg.Key = rand.Text()
	server, err := New(ctx, cfg)
	if err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		server.close()
		return nil, err
	}
	httpServer := &http.Server{Handler: server.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go httpServer.Serve(listener)
	go func() {
		<-ctx.Done()
		server.Wait()
		shutdown, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		// A request still under way keeps its folders, as a rename has a fleet entry to follow it.
		if httpServer.Shutdown(shutdown) == nil {
			server.close()
		}
	}()
	c := NewClient("http://"+listener.Addr().String(), cfg.Key)
	c.local = true
	return c, nil
}

// Stops reports whether stopping Studio now would cut off a download or move: one studio-agent run
// inside Studio has under way, as one beside Radiance carries on by itself.
func (c *Client) Stops(ctx context.Context) bool {
	if c == nil || !c.local {
		return false
	}
	listing, err := c.List(ctx)
	if err != nil {
		slog.Warn("Studio could not list its downloads before an update", "error", err)
	}
	return slices.ContainsFunc(listing.Downloads, Download.Active)
}
