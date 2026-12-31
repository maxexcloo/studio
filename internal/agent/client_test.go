package agent

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// An agent that stops answering fails a call that has no time limit of its own, but for a checksum, which is
// answered once the file is read through.
func TestAnAgentThatDoesNotAnswerIsGivenUpOn(t *testing.T) {
	t.Parallel()
	stop := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != checksums {
			<-stop
			return
		}
		time.Sleep(200 * time.Millisecond)
		_, _ = w.Write([]byte(`{"sha256":"abc"}`))
	}))
	defer server.Close()
	defer close(stop)
	client := NewClient(server.URL, "key")
	client.http.Transport.(*http.Transport).ResponseHeaderTimeout = 50 * time.Millisecond
	if err := client.Follow(t.Context(), "1", func(Download) {}); err == nil {
		t.Error("following a download never gave up")
	}
	if sum, err := client.Checksum(t.Context(), "models", "", "a.rad"); err != nil || sum != "abc" {
		t.Errorf("a slow checksum came back %q %v", sum, err)
	}
}
