package cloud

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Chat asks again after a blip, up to twice, and returns a limit, a refusal or a wait past the
// caller's own time at once. Not parallel: it changes transientBackoff and the transport clients copy.
func TestChatRetriesBlips(t *testing.T) {
	backoff := transientBackoff
	t.Cleanup(func() { transientBackoff = backoff })
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	for name, tc := range map[string]struct {
		statuses []int // 0 drops the connection, 200 answers
		after    string
		backoff  time.Duration
		calls    int
		ok       bool
	}{
		"server error":          {[]int{500, 503, 200}, "", 0, 3, true},
		"dropped connection":    {[]int{0, 200}, "", 0, 2, true},
		"short limit":           {[]int{429, 200}, "1", 0, 2, true},
		"three blips":           {[]int{502, 502, 502, 200}, "", 0, 3, false},
		"limit without a reset": {[]int{429, 200}, "", 0, 1, false},
		"long limit":            {[]int{429, 200}, "60", 0, 1, false},
		"rejected key":          {[]int{401, 200}, "", 0, 1, false},
		"past the deadline":     {[]int{503, 200}, "", time.Hour, 1, false},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				transientBackoff = []time.Duration{tc.backoff, tc.backoff}
				var calls atomic.Int32
				gateway := httptest.NewTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.Method == http.MethodGet {
						fmt.Fprint(w, `{"data":[{"id":"cloud/writer"}]}`)
						return
					}
					status := tc.statuses[calls.Add(1)-1]
					if status == 0 {
						panic(http.ErrAbortHandler)
					}
					if tc.after != "" {
						w.Header().Set("Retry-After", tc.after)
					}
					w.WriteHeader(status)
					fmt.Fprint(w, `{"choices":[{"message":{"content":"ok"}}]}`)
				}))
				original := http.DefaultTransport
				http.DefaultTransport = gateway.Client().Transport
				cloud, _, err := chatGateway{URL: inMemory, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
				http.DefaultTransport = original
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
				defer cancel()
				reply, err := cloud.Chat(ctx, "cloud/writer", nil)
				if int(calls.Load()) != tc.calls || (err == nil) != tc.ok || tc.ok && reply != "ok" || ctx.Err() != nil {
					t.Fatalf("%d calls, want %d: %q %v", calls.Load(), tc.calls, reply, err)
				}
			})
		})
	}
}
