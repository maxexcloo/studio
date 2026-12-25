package radiance

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// Another address is tried without the key, and asking for one counts as answering.
func TestTheKeyStaysOnItsHost(t *testing.T) {
	var sent []string
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = append(sent, r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer other.Close()
	if err := New("http://radiance.test", "fixture-key").At(other.URL).Reach(t.Context()); err != nil || len(sent) != 1 || sent[0] != "" {
		t.Fatalf("%v, sent %q", err, sent)
	}
	if err := New(other.URL, "fixture-key").At(other.URL + "/").Reach(t.Context()); err == nil || sent[1] != "Bearer fixture-key" {
		t.Fatalf("%v, sent %q", err, sent)
	}
}
