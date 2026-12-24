package agent

import (
	"context"
	"crypto/rand"
	"net"
	"net/http"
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
		return nil, err
	}
	httpServer := &http.Server{Handler: server.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go httpServer.Serve(listener)
	go func() {
		<-ctx.Done()
		server.Wait()
		_ = httpServer.Close()
	}()
	c := NewClient("http://"+listener.Addr().String(), cfg.Key)
	c.local = true
	return c, nil
}
