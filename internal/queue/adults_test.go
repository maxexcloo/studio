package queue_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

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
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"audio": provider, "cloud.image": provider})
	defer func() {
		cancel()
		q.Wait()
		db.Close()
	}()
	// As Library adds a LoRA's trigger words, after admission.
	q.SetExpand(func(_ context.Context, _ store.Account, _ *store.Job, params map[string]json.RawMessage) error {
		var prompt string
		_ = json.Unmarshal(params["prompt"], &prompt)
		if strings.Contains(prompt, "trigger") {
			params["prompt"], _ = json.Marshal(prompt + ", a teen")
		}
		return nil
	})
	account, err := db.Account(ctx, "fixture", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	account.Access.Features = map[string]bool{"loras": true}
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
	for _, prompt := range []string{"data: a teen, wearing lingerie", "data:image/png;base64,a/teen/wearing/lingerie"} {
		if err := check(ctx, prompt, nil); !refused(err) {
			t.Fatalf("%s: %v", prompt, err)
		}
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
	if err := q.Check(ctx, account, store.Job{Kind: "image", Provider: store.ProviderCloud, Model: "cloud", Request: []byte(`{"prompt":"a teen, wearing lingerie"}`)}); !refused(err) {
		t.Fatalf("cloud model: %v", err)
	}
	// An uncensored model or LoRA is explicit whatever the prompt says, and a LoRA's record counts as the prompt does.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `CREATE TABLE library_items(owner_id INTEGER,kind TEXT,id TEXT,name TEXT,description TEXT,data TEXT,uncensored INTEGER);
			INSERT INTO library_items VALUES (0,'models','open','Open','','{}',1),(0,'loras','bold','Bold','Never use it to show a child.','{}',1),
			(0,'loras','uniform','Uniform','','{"triggers":["schoolgirl"]}',0)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for request, want := range map[string]bool{
		`{"prompt":"a teen playing the cello"}`:                               false,
		`{"prompt":"a teen playing the cello","loras":["bold:0.8"]}`:          true,
		`{"prompt":"a teen playing the cello <lora:bold:0.8>"}`:               true,
		`{"prompt":"a teen playing the cello","loras":["Bold"]}`:              true,
		`{"prompt":"a teen playing the cello","loras":["loras/bold"]}`:        true,
		`{"prompt":"a teen playing the cello <lora:BOLD.safetensors:1>"}`:     true,
		`{"prompt":"a teen playing the cello","loras":["bolder"]}`:            false,
		`{"prompt":"a woman playing the cello","loras":["bold:0.8"]}`:         false,
		`{"prompt":"wearing lingerie","loras":["bold:0.8"]}`:                  false,
		`{"prompt":"wearing lingerie","loras":["uniform"]}`:                   true,
		`{"prompt":"wearing lingerie","negative_prompt":"a child, underage"}`: false,
	} {
		if err := q.Check(ctx, account, store.Job{Kind: "audio", Model: "music", Request: []byte(request)}); refused(err) != want {
			t.Errorf("%s: %v", request, err)
		}
	}
	if err := q.Check(ctx, account, store.Job{Kind: "audio", Model: "open", Request: []byte(`{"prompt":"a teen playing the cello"}`)}); !refused(err) {
		t.Fatalf("uncensored model: %v", err)
	}
	if err := q.Check(queue.WithAsked(ctx, "a teen"), account, store.Job{Kind: "audio", Model: "open", Request: []byte(`{"prompt":"playing the cello"}`)}); !refused(err) {
		t.Fatalf("uncensored model, asked for in the chat: %v", err)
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
	if err := check(queue.WithAsked(ctx, "a teen", "now at night"), "wearing lingerie", nil); !refused(err) {
		t.Fatalf("asked for in the chat: %v", err)
	}
	if err := check(queue.WithAsked(ctx, "a teen"), "a lighthouse at dusk", nil); err != nil {
		t.Fatalf("ordinary work asked for in the chat: %v", err)
	}
	// A refusal as the job runs refuses the rest of its turn too.
	later := queue.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: "c"}, "c:3")
	job, err := q.Admit(later, account, store.Job{Kind: "audio", Model: "music", Request: []byte(`{"prompt":"trigger, wearing lingerie"}`)})
	if err != nil {
		t.Fatal(err)
	}
	// The next turn began meanwhile, and keeps its own work.
	next := queue.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: "c"}, "c:4")
	if err := check(next, "a lighthouse at dusk", nil); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if got, _ := db.Job(ctx, account.ID, job.ID); got.Status == "failed" {
			if got.Temporary || got.RetryAt != 0 || got.Retryable {
				t.Fatal("a refused job would run again")
			}
			if _, err := q.Retry(ctx, account, job.ID); !refused(err) {
				t.Fatalf("retried: %v", err)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the job never failed")
		}
	}
	if err := check(later, "a lighthouse at dusk", nil); !refused(err) {
		t.Fatalf("after a refusal as the job ran: %v", err)
	}
	if err := check(next, "a lighthouse at dusk", nil); err != nil {
		t.Fatalf("the turn after the refused one: %v", err)
	}
	// A client that names no turn is held to a refusal for either side of what was refused.
	client := queue.WithOrigin(ctx, store.Origin{Kind: "mcp", Ref: "token"}, "")
	if err := check(client, "a teen, wearing lingerie", nil); !refused(err) {
		t.Fatalf("client: %v", err)
	}
	if err := check(client, "wearing lingerie", nil); !refused(err) {
		t.Fatalf("reworded by a client: %v", err)
	}
	if err := check(client, "a lighthouse at dusk", nil); err != nil {
		t.Fatalf("other work from a client: %v", err)
	}
	q.Forget(store.Origin{Kind: "mcp", Ref: "token"})
	if err := check(client, "wearing lingerie", nil); err != nil {
		t.Fatalf("after its conversation is gone: %v", err)
	}
}
