package remote

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"
)

func TestPublicAddress(t *testing.T) {
	for address, public := range map[string]bool{
		"127.0.0.1":        false,
		"::1":              false,
		"10.1.2.3":         false,
		"169.254.169.254":  false,
		"100.64.0.1":       false,
		"fd00::1":          false,
		"::ffff:127.0.0.1": false,
		"64:ff9b::7f00:1":  false,
		"64:ff9b:1::1":     false,
		"100::1":           false,
		"2001::1":          false,
		"8.8.8.8":          true,
		"2606:4700::1111":  true,
	} {
		if got := publicAddress(netip.MustParseAddr(address)); got != public {
			t.Errorf("publicAddress(%s) = %v, want %v", address, got, public)
		}
	}
}

func TestPublicMediaClientRefusesLocalHosts(t *testing.T) {
	if _, err := PublicMediaClient().Get("http://localhost/"); err == nil {
		t.Fatal("fetched a loopback host")
	}
}

func TestStallGuardAbortsStalledBodyAndAllowsFlowingBody(t *testing.T) {
	t.Parallel()
	stalled := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer stalled.Close()
	client := &http.Client{Transport: stallGuard{http.DefaultTransport, 40 * time.Millisecond}}
	res, err := client.Get(stalled.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if _, err := io.ReadAll(res.Body); err == nil {
		t.Fatal("stalled body should have failed")
	}

	flowing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(200)
		for range 5 {
			_, _ = w.Write([]byte("chunk"))
			w.(http.Flusher).Flush()
			time.Sleep(15 * time.Millisecond)
		}
	}))
	defer flowing.Close()
	res2, err := client.Get(flowing.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res2.Body.Close()
	body, err := io.ReadAll(res2.Body)
	if err != nil || string(body) != "chunkchunkchunkchunkchunk" {
		t.Fatalf("flowing body failed: %q %v", body, err)
	}
}
