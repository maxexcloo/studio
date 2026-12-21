package httpapi_test

import (
	"bufio"
	"testing"
)

func TestAccountStreamResumesFromOpeningHeartbeatAndReset(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	open := request(t, f, "GET", "/api/events", "", nil, 200)
	first := eventOf(t, bufio.NewReader(open.Body), "heartbeat")
	open.Body.Close()
	if first.id == "" {
		t.Fatal("fresh stream did not send a cursor")
	}
	request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false}`, nil, 200).Body.Close()
	// A new EventSource resumes from its URL.
	reconnected := request(t, f, "GET", "/api/events?since="+first.id, "", nil, 200)
	reader := bufio.NewReader(reconnected.Body)
	missed := until(t, reader, func(event) bool { return true })
	caughtUp := eventOf(t, reader, "heartbeat")
	reconnected.Body.Close()
	if missed.kind != "preferences.changed" || missed.id != caughtUp.id || missed.id == first.id {
		t.Fatalf("opening heartbeat skipped or failed to cover a missed event: %+v %+v", missed, caughtUp)
	}

	// EventSource's own reconnect sends the header, which wins over the URL it was opened with.
	stale := request(t, f, "GET", "/api/events?since="+first.id, "", map[string]string{"Last-Event-ID": "before-restart"}, 200)
	reset := eventOf(t, bufio.NewReader(stale.Body), "reset")
	stale.Body.Close()
	if reset.id != missed.id {
		t.Fatalf("reset did not give the account's current cursor: %+v", reset)
	}
	request(t, f, "PATCH", "/api/preferences", `{"promptHistory":true}`, nil, 200).Body.Close()
	missed = eventOf(t, stream(t, f, reset.id), "preferences.changed")
	if missed.id == "" || missed.id == reset.id {
		t.Fatalf("reset cursor lost a missed event: %+v", missed)
	}
}

func TestFirstStreamResetsWhenAChangeMayPredateIt(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "http://127.0.0.1:1")
	first := func(path string) string {
		res := request(t, f, "GET", path, "", nil, 200)
		defer res.Body.Close()
		return until(t, bufio.NewReader(res.Body), func(event) bool { return true }).kind
	}
	if kind := first("/api/events?age=60000"); kind != "heartbeat" {
		t.Fatalf("a page that missed nothing was reset: %s", kind)
	}
	// A change after the page's reads but before its stream, which neither would show.
	request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false}`, nil, 200).Body.Close()
	if kind := first("/api/events?age=60000"); kind != "reset" {
		t.Fatalf("a page that may have missed a change was not reset: %s", kind)
	}
	if kind := first("/api/events?age=0"); kind != "heartbeat" {
		t.Fatalf("a change before the page began reading reset it: %s", kind)
	}
}
