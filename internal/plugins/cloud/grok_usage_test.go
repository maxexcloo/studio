package cloud

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestGrokUsageHoldsUntilTheWeekResets(t *testing.T) {
	var calls atomic.Int32
	var answer atomic.Value
	answer.Store(`{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":\"85.5\",\"currentPeriod\":{\"end\":\"2999-01-01T00:00:00+00:00\"}}}"}`)
	management := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer management" {
			http.Error(w, "unauthorised", 401)
			return
		}
		switch r.URL.Path {
		case "/v8/management/credentials":
			fmt.Fprint(w, `{"files":[{"provider":"codex","auth_index":"a"},{"provider":"xai","auth_index":"b"},{"provider":"xai","auth_index":"c","disabled":true}]}`)
		case "/v8/management/requests/api-call":
			var call struct{ AuthIndex, URL string }
			if json.NewDecoder(r.Body).Decode(&call) != nil || call.URL != "https://cli-chat-proxy.grok.com/v1/billing?format=credits" {
				http.Error(w, "bad call", 400)
				return
			}
			fmt.Fprint(w, answer.Load())
		default:
			http.NotFound(w, r)
		}
	}))
	defer management.Close()
	t.Setenv("STUDIO_TEST_CLIPROXY_MANAGEMENT", "management")
	g, err := newGrokUsage(&grokUsageSource{URL: management.URL, KeyEnv: "STUDIO_TEST_CLIPROXY_MANAGEMENT"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if usage := g.read(ctx); len(usage) != 1 || usage[0].Label != "Grok" || usage[0].Used == nil || *usage[0].Used != 85.5 ||
		usage[0].ResetsAt != "2999-01-01T00:00:00+00:00" || !g.held(ctx) || calls.Load() != 2 {
		t.Fatalf("Grok's weekly usage was not read once and held: %+v after %d calls", usage, calls.Load())
	}
	answer.Store(`{"status_code":502,"body":""}`)
	g.refresh()
	if !g.held(ctx) {
		t.Fatal("a failed read should keep the week's last usage")
	}
	answer.Store(`{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":3}}"}`)
	g.refresh()
	if usage := g.read(ctx); g.held(ctx) || *usage[0].Used != 3 {
		t.Fatalf("a new week should release the hold: %+v", usage)
	}
}

func TestGrokUsageKeepsMultiAccountHoldWhenCredentialsFail(t *testing.T) {
	var failCreds atomic.Bool
	management := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v8/management/credentials":
			if failCreds.Load() {
				http.Error(w, "down", 502)
				return
			}
			fmt.Fprint(w, `{"files":[{"provider":"xai","auth_index":"a"},{"provider":"xai","auth_index":"b"}]}`)
		case "/v8/management/requests/api-call":
			fmt.Fprint(w, `{"status_code":200,"body":"{\"config\":{\"creditUsagePercent\":90,\"currentPeriod\":{\"end\":\"2999-01-01T00:00:00+00:00\"}}}"}`)
		}
	}))
	defer management.Close()
	t.Setenv("STUDIO_TEST_CLIPROXY_MULTI", "management")
	g, err := newGrokUsage(&grokUsageSource{URL: management.URL, KeyEnv: "STUDIO_TEST_CLIPROXY_MULTI"})
	if err != nil {
		t.Fatal(err)
	}
	if !g.held(t.Context()) {
		t.Fatal("expected multi-account hold")
	}
	failCreds.Store(true)
	g.refresh()
	if !g.held(t.Context()) {
		t.Fatal("transient /credentials failure dropped multi-account hold")
	}
}
