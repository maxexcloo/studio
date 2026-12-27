package queue

import (
	"context"
	"database/sql"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestRefusalsAreBounded(t *testing.T) {
	var r refusals
	for i := range maxRefusals + 5 {
		r.add(store.Origin{Kind: "chat", Ref: strconv.Itoa(i)}, "t")
	}
	if len(r.at) != maxRefusals {
		t.Fatalf("%d kept", len(r.at))
	}
	if _, ok := r.when(store.Origin{Kind: "chat", Ref: strconv.Itoa(maxRefusals + 4)}, "t"); !ok {
		t.Fatal("the newest went first")
	}
}

// A pool counts as uncensored where a member it may run on is.
func TestAPoolIsJudgedByItsMembers(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `CREATE TABLE library_items(owner_id INTEGER,kind TEXT,id TEXT,name TEXT,description TEXT,data TEXT,uncensored INTEGER);
			INSERT INTO library_items VALUES (0,'models','open-1','Open','','{}',1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	q := &Queue{db: db, view: &fleetView{cards: map[string]radiance.Model{"pool": {Virtual: true, Pool: []string{"plain", "open-1"}}}, at: time.Now()}}
	for model, want := range map[string]bool{"plain": false, "pool": true} {
		if _, explicit, err := q.words(ctx, 1, store.Job{Kind: "image", Model: model}, nil); err != nil || explicit != want {
			t.Errorf("%s: %v, %v", model, explicit, err)
		}
	}
}
