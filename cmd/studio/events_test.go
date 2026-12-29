package main

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestEventStreamsShutdownAndReconnect(t *testing.T) {
	t.Parallel()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	// Each request dials its own connection. With a pool, a dial started while /api/me's connection
	// was still on its way back can be left unused, and Shutdown waits 5 seconds for a connection
	// that has sent no request.
	client := &http.Client{Jar: jar, Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}

	hub := events.New()
	server, origin := serveEvents(t, accounts, hub)
	me, err := client.Get(origin + "/api/me")
	if err != nil {
		t.Fatal(err)
	}
	me.Body.Close()
	first := connectEvents(t, client, origin, "")
	firstReader := bufio.NewReader(first)
	if id := readEvent(t, firstReader, "heartbeat"); id == "" {
		t.Fatal("opening heartbeat has no ID")
	}
	if err := hub.Publish(1, "job.queued", 1); err != nil {
		t.Fatal(err)
	}
	firstID := readEvent(t, firstReader, "job.queued")
	if firstID == "" {
		t.Fatal("queued event has no ID")
	}

	if err := hub.Publish(1, "job.progress", 1); err != nil {
		t.Fatal(err)
	}
	reconnect := connectEvents(t, client, origin, firstID)
	reader := bufio.NewReader(reconnect)
	lastID := readEvent(t, reader, "job.progress")
	if lastID == "" || lastID == firstID {
		t.Fatal("replayed progress has the wrong ID")
	}

	shutdown, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdown); err != nil {
		t.Fatalf("open streams held up shutdown: %v", err)
	}
	if _, err := io.ReadAll(firstReader); err != nil {
		t.Fatalf("first connection did not close cleanly: %v", err)
	}
	if _, err := io.ReadAll(reader); err != nil {
		t.Fatalf("second connection did not close cleanly: %v", err)
	}

	hub = events.New()
	_, origin = serveEvents(t, accounts, hub)
	restarted := bufio.NewReader(connectEvents(t, client, origin, lastID))
	resetID := readEvent(t, restarted, "reset")
	if resetID == "" || resetID == lastID {
		t.Fatal("reset did not replace the expired Last-Event-ID")
	}
	if id := readEvent(t, restarted, "heartbeat"); id != resetID {
		t.Fatal("opening heartbeat lost the reset cursor")
	}
	if err := hub.Publish(1, "job.done", 1); err != nil {
		t.Fatal(err)
	}
	readEvent(t, restarted, "job.done")
}

// A proxy may speak HTTP/2 without TLS, over which an event stream still sends each event at once.
func TestEventStreamsOverUnencryptedHTTP2(t *testing.T) {
	t.Parallel()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "single-user"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	_, origin := serveEvents(t, accounts, hub)
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	var protocols http.Protocols
	protocols.SetUnencryptedHTTP2(true)
	client := &http.Client{Jar: jar, Transport: &http.Transport{Protocols: &protocols}}
	t.Cleanup(client.CloseIdleConnections)
	me, err := client.Get(origin + "/api/me")
	if err != nil {
		t.Fatal(err)
	}
	me.Body.Close()
	if me.ProtoMajor != 2 {
		t.Fatalf("answered over %s", me.Proto)
	}
	reader := bufio.NewReader(connectEvents(t, client, origin, ""))
	readEvent(t, reader, "heartbeat")
	if err := hub.Publish(1, "job.queued", 1); err != nil {
		t.Fatal(err)
	}
	readEvent(t, reader, "job.queued")
}

func serveEvents(t *testing.T, accounts *auth.Service, hub *events.Hub) (*http.Server, string) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	api := httpapi.API{Auth: accounts, Events: hub}
	server := newServer(t.Context(), listener.Addr().String(), api)
	t.Cleanup(func() { server.Close() })
	go server.Serve(listener)
	return server, "http://" + listener.Addr().String()
}

func connectEvents(t *testing.T, client *http.Client, origin, last string) io.ReadCloser {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, origin+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Last-Event-ID", last)
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { res.Body.Close() })
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("unexpected stream response: %s", res.Status)
	}
	return res.Body
}

func readEvent(t *testing.T, reader *bufio.Reader, want string) string {
	t.Helper()
	var id, kind string
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("reading %s event: %v", want, err)
		}
		switch {
		case line == "\n" && kind != "":
			if kind != want {
				t.Fatalf("got %s event, want %s", kind, want)
			}
			return id
		case strings.HasPrefix(line, "id: "):
			id = strings.TrimSpace(strings.TrimPrefix(line, "id: "))
		case strings.HasPrefix(line, "event: "):
			kind = strings.TrimSpace(strings.TrimPrefix(line, "event: "))
		}
	}
}
