package httpapi_test

import (
	"bufio"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// An open page's events stop with its session: at once where it signs out or another page signs it out, and
// by the next heartbeat where the session ended any other way. Another session's go on.
func TestAStreamEndsWithItsSession(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		db, err := apitest.OpenDB(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		local, err := auth.New(t.Context(), db, config.Auth{Mode: "local"}, "http://localhost")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := auth.CreateAdmin(t.Context(), db, "ada", "correct horse"); err != nil {
			t.Fatal(err)
		}
		studio := httpapi.API{Auth: local, DB: db, Events: events.New(), Radiance: radiance.New("http://127.0.0.1:1", ""), PublicURL: "http://localhost"}.Handler()
		ask := func(method, path, body, cookie string) *httptest.ResponseRecorder {
			r := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
			r.Header.Set("Cookie", cookie)
			w := httptest.NewRecorder()
			studio.ServeHTTP(w, r)
			return w
		}
		signIn := func() string {
			t.Helper()
			res := ask("POST", "/api/sign-in", `{"username":"ada","password":"correct horse"}`, "").Result()
			if res.StatusCode != http.StatusNoContent {
				t.Fatalf("signing in answered %d", res.StatusCode)
			}
			return res.Cookies()[0].Name + "=" + res.Cookies()[0].Value
		}
		// open is a page following its events; its channel closes when they end.
		open := func(cookie string) <-chan struct{} {
			ended := make(chan struct{})
			go func() { defer close(ended); ask("GET", "/api/events", "", cookie) }()
			synctest.Wait()
			return ended
		}
		over := func(stream <-chan struct{}) bool {
			synctest.Wait()
			select {
			case <-stream:
				return true
			default:
				return false
			}
		}

		signedOut, signedOutElsewhere, ended, kept := signIn(), signIn(), signIn(), signIn()
		streams := map[string]<-chan struct{}{}
		for _, cookie := range []string{signedOut, signedOutElsewhere, ended, kept} {
			streams[cookie] = open(cookie)
		}
		time.Sleep(time.Minute)
		for _, stream := range streams {
			if over(stream) {
				t.Fatal("a stream ended while its session lasted")
			}
		}

		if ask("POST", "/api/auth/logout", "{}", signedOut); !over(streams[signedOut]) {
			t.Error("a page signed out and its events went on")
		}
		if over(streams[signedOutElsewhere]) || over(streams[ended]) || over(streams[kept]) {
			t.Error("a page signed out and another's events stopped")
		}

		if err := db.Accounts.DeleteSession(t.Context(), accounts.TokenHash(ended[strings.Index(ended, "=")+1:])); err != nil {
			t.Fatal(err)
		}
		if time.Sleep(20 * time.Second); !over(streams[ended]) {
			t.Error("a session ended and its page's events went on past a heartbeat")
		}
		if over(streams[signedOutElsewhere]) || over(streams[kept]) {
			t.Error("a session ended and another's events stopped")
		}

		if ask("DELETE", "/api/sessions", "", kept); !over(streams[signedOutElsewhere]) {
			t.Error("a page signed the others out and their events went on")
		}
		if over(streams[kept]) {
			t.Error("a page signed the others out and its own events stopped")
		}
		if ask("POST", "/api/auth/logout", "{}", kept); !over(streams[kept]) {
			t.Error("the last page signed out and its events went on")
		}
	})
}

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
	if missed.Kind != "preferences.patched" || missed.ID != caughtUp.ID || missed.ID == first.ID {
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
	missed = apitest.EventOf(t, apitest.Stream(t, f, reset.ID), "preferences.patched")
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
