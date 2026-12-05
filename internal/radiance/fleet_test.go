package radiance

import (
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

func TestLearnFleetStoresColdModelCapabilities(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	reconnected := make(chan struct{}, 1)
	client := New("http://"+address, "fixture")
	client.OnReconnect(func() { reconnected <- struct{}{} })

	if err := client.LearnFleet(ctx, db); err == nil {
		t.Fatal("an unreachable Radiance answered")
	}
	listener, err = net.Listen("tcp", address)
	if err != nil {
		t.Skipf("could not listen again on %s: %v", address, err)
	}
	server := &httptest.Server{Listener: listener, Config: &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/admin/fleet" || r.Header.Get("Authorization") != "Bearer fixture" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`{"models":[
			{"id":"cold-image","state":"cold","capabilities":{"image_generation":true, "chat":false}},
			{"id":"cold-image:style","adapter":true,"state":"cold"},
			{"id":"never-opened","state":"cold"}]}`))
	})}}
	server.Start()
	defer server.Close()

	if err := client.LearnFleet(ctx, db); err != nil {
		t.Fatal(err)
	}
	select {
	case <-reconnected:
	case <-time.After(5 * time.Second):
		t.Fatal("answering after being unreachable did not count as a reconnect")
	}
	known, err := db.KnownModels(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if string(known["cold-image"].Capabilities) != `{"image_generation":true,"chat":false}` || len(known) != 1 {
		t.Fatalf("fleet capabilities were not stored by model: %+v", known)
	}
}
