package queue_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Admission reads a job's prompt, what it is made straight from and the message that asked for it,
// and nothing else; what Enhance or a LoRA adds is read as it starts, whose refusal is final.
func TestSexualWorkNamingAMinorIsRefused(t *testing.T) {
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
	q.SetExpand(func(_ context.Context, _ accounts.Account, _ *jobs.Job, params map[string]json.RawMessage) error {
		params["prompt"] = []byte(`"a teen, wearing lingerie"`)
		return nil
	})
	account, err := db.Accounts.Account(ctx, "fixture", "Fixture")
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
	young, captioned := item("a teen in a classroom", "", nil), item("", "two kids on a beach", nil)
	grandchild := item("at sunset", "", young)
	const lingerie = `{"prompt":"wearing lingerie"}`
	for name, c := range map[string]struct {
		job     jobs.Job
		asked   string
		refused bool
	}{
		"prompt":           {jobs.Job{Request: []byte(`{"prompt":"a teen, wearing lingerie"}`)}, "", true},
		"cloud":            {jobs.Job{Kind: "image", Provider: provenance.ProviderCloud, Request: []byte(`{"prompt":"a teen, wearing lingerie"}`)}, "", true},
		"instructions":     {jobs.Job{Request: []byte(`{"prompt":"wearing lingerie","instructions":"sung by a teen"}`)}, "", true},
		"source's prompt":  {jobs.Job{Request: []byte(lingerie), Action: "edit", ParentID: young}, "", true},
		"source's caption": {jobs.Job{Request: []byte(lingerie), Action: "animate", ParentID: captioned}, "", true},
		"message":          {jobs.Job{Request: []byte(lingerie)}, "make it a teen", true},
		"older ancestor":   {jobs.Job{Request: []byte(lingerie), Action: "edit", ParentID: grandchild}, "", false},
		"not made from it": {jobs.Job{Request: []byte(lingerie), Action: "recreate", ParentID: young}, "", false},
		"negative prompt":  {jobs.Job{Request: []byte(`{"prompt":"wearing lingerie","negative_prompt":"a child"}`)}, "", false},
		"model":            {jobs.Job{Model: "lingerie", Request: []byte(`{"prompt":"a teen playing the cello"}`)}, "", false},
		"ordinary":         {jobs.Job{Request: []byte(`{"prompt":"a teen playing the cello"}`), Action: "edit", ParentID: young}, "a teen, please", false},
	} {
		if c.job.Kind == "" {
			c.job.Kind = "audio"
		}
		if c.job.Model == "" {
			c.job.Model = "music"
		}
		if err := q.Check(jobrequest.WithAsked(ctx, c.asked), account, c.job); errors.Is(err, safety.ErrRefused) != c.refused || !c.refused && err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	job, err := q.Admit(ctx, account, jobs.Job{Kind: "audio", Model: "music", Request: []byte(`{"prompt":"a lighthouse"}`)})
	if err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if got, _ := db.Jobs.Job(ctx, account.ID, job.ID); got.Status == "failed" {
			if got.Temporary || got.RetryAt != 0 || got.Error != safety.ErrRefused.Error() {
				t.Fatalf("job = %+v", got)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the job never failed")
		}
	}
}
