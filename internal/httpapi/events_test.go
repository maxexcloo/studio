package httpapi_test

import (
	"bufio"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

func TestAccountStreamResumesFromOpeningHeartbeatAndReset(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	open := apitest.Request(t, f, "GET", "/api/events", "", nil, 200)
	first := apitest.EventOf(t, bufio.NewReader(open.Body), "heartbeat")
	open.Body.Close()
	if first.ID == "" {
		t.Fatal("fresh stream did not send a cursor")
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false}`, nil, 200).Body.Close()
	// A new EventSource resumes from its URL.
	reconnected := apitest.Request(t, f, "GET", "/api/events?since="+first.ID, "", nil, 200)
	reader := bufio.NewReader(reconnected.Body)
	missed := apitest.Until(t, reader, func(apitest.Event) bool { return true })
	caughtUp := apitest.EventOf(t, reader, "heartbeat")
	reconnected.Body.Close()
	if missed.Kind != "preferences.changed" || missed.ID != caughtUp.ID || missed.ID == first.ID {
		t.Fatalf("opening heartbeat skipped or failed to cover a missed event: %+v %+v", missed, caughtUp)
	}

	// EventSource's own reconnect sends the header, which wins over the URL it was opened with.
	stale := apitest.Request(t, f, "GET", "/api/events?since="+first.ID, "", map[string]string{"Last-Event-ID": "before-restart"}, 200)
	reset := apitest.EventOf(t, bufio.NewReader(stale.Body), "reset")
	stale.Body.Close()
	if reset.ID != missed.ID {
		t.Fatalf("reset did not give the account's current cursor: %+v", reset)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":true}`, nil, 200).Body.Close()
	missed = apitest.EventOf(t, apitest.Stream(t, f, reset.ID), "preferences.changed")
	if missed.ID == "" || missed.ID == reset.ID {
		t.Fatalf("reset cursor lost a missed event: %+v", missed)
	}
}

func TestFirstStreamResetsWhenAChangeMayPredateIt(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "http://127.0.0.1:1")
	first := func(path string) string {
		res := apitest.Request(t, f, "GET", path, "", nil, 200)
		defer res.Body.Close()
		return apitest.Until(t, bufio.NewReader(res.Body), func(apitest.Event) bool { return true }).Kind
	}
	if kind := first("/api/events?age=60000"); kind != "heartbeat" {
		t.Fatalf("a page that missed nothing was reset: %s", kind)
	}
	// A change after the page's reads but before its stream, which neither would show.
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"promptHistory":false}`, nil, 200).Body.Close()
	if kind := first("/api/events?age=60000"); kind != "reset" {
		t.Fatalf("a page that may have missed a change was not reset: %s", kind)
	}
	if kind := first("/api/events?age=0"); kind != "heartbeat" {
		t.Fatalf("a change before the page began reading reset it: %s", kind)
	}
}
