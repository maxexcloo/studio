package remote

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// An order leaves only once sending allows it, and none of its body does when sending fails.
func TestAnOrderWaitsForSending(t *testing.T) {
	t.Parallel()
	const body = `{"prompt":"a gum tree"}`
	for name, failure := range map[string]error{"allowed": nil, "refused": errors.New("not saved")} {
		var allowed atomic.Bool
		got := make(chan string, 1)
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			data, err := io.ReadAll(r.Body)
			if !allowed.Load() || err != nil {
				data = append(data, " early or cut short"...)
			}
			got <- string(data)
			_, _ = io.WriteString(w, `{"id":"1"}`)
		}))
		client, err := New(upstream.URL, "", time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		calls := 0
		var out struct{ ID string }
		err = client.Order(context.Background(), "/orders", []byte(body), func() error {
			calls++
			allowed.Store(failure == nil)
			return failure
		}, &out)
		upstream.Close()
		if !errors.Is(err, failure) || calls != 1 {
			t.Errorf("%s: %d calls ended %v", name, calls, err)
		}
		if failure == nil {
			if sent := <-got; sent != body || out.ID != "1" {
				t.Errorf("the upstream got %q and answered %q", sent, out.ID)
			}
			continue
		}
		select {
		case sent := <-got:
			if sent != " early or cut short" {
				t.Errorf("a held order sent %q", sent)
			}
		default:
		}
	}
}
