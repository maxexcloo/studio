package store_test

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

func TestSaveSessionCapsNewestFiftyPerAccount(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Account(t.Context(), "a", "A")
	if err != nil {
		t.Fatal(err)
	}
	b, err := db.Account(t.Context(), "b", "B")
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(time.Hour)
	for i := range 55 {
		if err := db.SaveSession(t.Context(), a.ID, store.TokenHash(fmt.Sprintf("a-%02d", i)), "", base.Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.SaveSession(t.Context(), b.ID, store.TokenHash("b-0"), "", base); err != nil {
		t.Fatal(err)
	}
	devices, err := db.SessionDevices(t.Context(), a.ID, "")
	if err != nil || len(devices) != 50 {
		t.Fatalf("account a sessions = %d (%v), want 50", len(devices), err)
	}
	if _, _, err := db.Session(t.Context(), store.TokenHash("a-00")); err == nil {
		t.Error("oldest session should have been evicted")
	}
	if _, _, err := db.Session(t.Context(), store.TokenHash("a-54")); err != nil {
		t.Errorf("newest session missing: %v", err)
	}
	if _, _, err := db.Session(t.Context(), store.TokenHash("b-0")); err != nil {
		t.Errorf("other account session evicted: %v", err)
	}
}
