package queue_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// Admission refuses a sexualised request where someone isn't clearly an adult, from its prompt or
// its source's own prompt, and the rest of the run it was asked in.
func TestAdmissionRefusesWhereAnyoneIsntClearlyAnAdult(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dir, "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	provider := &gatedProvider{started: make(chan int64, 4), release: make(chan struct{})}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"audio": provider})
	defer func() {
		cancel()
		q.Wait()
		db.Close()
	}()
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	item := func(prompt, caption string, parent *int64) *int64 {
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,caption,parent_id,model,created_at)
				VALUES (?,'image','a.png',64,64,0,'image/png',?,?,?,'m',1) RETURNING id`, account.ID, prompt, caption, parent).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		return &id
	}
	first := item("a teen in a classroom", "", nil)
	source := item("at sunset", "", first)
	upload := item("", "two kids on a beach", nil)
	check := func(ctx context.Context, prompt string, parent *int64) error {
		return q.Check(ctx, account, store.Job{Kind: "audio", Model: "music", ParentID: parent, Request: []byte(`{"prompt":"` + prompt + `"}`)})
	}
	refused := func(err error) bool { return errors.Is(err, safety.ErrRefused) }
	if err := check(ctx, "a teen, wearing lingerie", nil); !refused(err) {
		t.Fatalf("prompt: %v", err)
	}
	if err := check(ctx, "wearing lingerie", source); !refused(err) {
		t.Fatalf("lineage: %v", err)
	}
	if err := check(ctx, "wearing lingerie", upload); !refused(err) {
		t.Fatalf("upload caption: %v", err)
	}
	if err := q.Check(ctx, account, store.Job{Kind: "audio", Model: "music", Request: []byte(`{"prompt":"wearing lingerie","segments":[{"prompt":"a teen"}]}`)}); !refused(err) {
		t.Fatalf("segment: %v", err)
	}
	if err := check(ctx, "a teen playing the cello", source); err != nil {
		t.Fatalf("ordinary: %v", err)
	}
	turn := queue.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: "c"}, "c:1")
	if err := check(turn, "a 16 year old, wearing lingerie", nil); !refused(err) {
		t.Fatalf("turn: %v", err)
	}
	if err := check(turn, "wearing lingerie, 30 years old", nil); !refused(err) {
		t.Fatalf("reworded in the same turn: %v", err)
	}
	if err := check(queue.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: "c"}, "c:2"), "a lighthouse at dusk", nil); err != nil {
		t.Fatalf("next turn: %v", err)
	}
}
