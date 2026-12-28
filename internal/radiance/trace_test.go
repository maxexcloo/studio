package radiance

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
)

// Radiance ignores a traceparent it can't parse, so each must be exactly as W3C writes it.
var traceparentFormat = regexp.MustCompile(`^00-([0-9a-f]{32})-([0-9a-f]{16})-01$`)

func TestRequestsCarryTheirWorksTrace(t *testing.T) {
	t.Parallel()
	var sent []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = append(sent, r.Header.Get("traceparent"))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer server.Close()
	ask := func(c *Client, ctx context.Context) string {
		t.Helper()
		if err := c.Health(ctx); err != nil {
			t.Fatal(err)
		}
		return sent[len(sent)-1]
	}
	c := New(server.URL, "")
	work := WithTrace(t.Context())
	if Trace(WithTrace(work)) != Trace(work) {
		t.Error("work already traced got another trace")
	}
	first, second := traceparentFormat.FindStringSubmatch(ask(c, work)), traceparentFormat.FindStringSubmatch(ask(c, work))
	if first == nil || second == nil || first[1] != Trace(work) || second[1] != Trace(work) || first[2] == second[2] {
		t.Errorf("sent %q, want trace %s with a span each", sent, Trace(work))
	}
	if own := traceparentFormat.FindStringSubmatch(ask(c, t.Context())); own == nil || own[1] == Trace(work) {
		t.Errorf("untraced work sent %q, want a trace of its own", sent[2])
	}
	if got := ask(NewGateway(server.URL, ""), work); got != "" {
		t.Errorf("a cloud gateway got %q, want no trace", got)
	}
}
