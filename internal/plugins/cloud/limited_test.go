package cloud

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func TestOnlyAgentsWorkIsLimited(t *testing.T) {
	for origin, want := range map[string]bool{"": false, store.OriginComposer: false, "compare": false, "chat": true, "mcp": true, "dream": true} {
		if got := limited(store.Job{Origin: origin}); got != want {
			t.Errorf("origin %q limited %v, want %v", origin, got, want)
		}
	}
}

func TestCloudBillingErrorSanitisedAndCancelSuppressed(t *testing.T) {
	billing := &remote.Error{Status: 402, Message: "Insufficient credits at https://billing.example.test", Detail: `{"error":"Insufficient credits at https://billing.example.test"}`}
	clean := userError(billing)
	if clean.Error() != radiance.BillingErrorMessage || strings.Contains(clean.Error(), "billing.example.test") {
		t.Fatalf("billing error leaked: %q", clean)
	}
	if refusal(billing) != "quota" {
		t.Fatalf("expected quota refusal, got %q", refusal(billing))
	}
	gw502 := &remote.Error{Status: 502, Detail: "Your team has used all available credits https://console.example.test"}
	if refusal(gw502) != "quota" || userError(gw502).Error() != radiance.BillingErrorMessage {
		t.Fatalf("502 billing error not handled: refusal=%q err=%q", refusal(gw502), userError(gw502))
	}

	var deletes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		deletes.Add(1)
		w.WriteHeader(404)
	}))
	defer srv.Close()
	rc, err := remote.New(srv.URL, "k", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	c := &cloud{client: rc}
	p := provider{cloud: c, kind: "video"}
	if err := p.Cancel(t.Context(), store.Job{RadianceID: "vid-other"}); err != nil || deletes.Load() != 1 {
		t.Fatalf("404 DELETE should be suppressed: err=%v deletes=%d", err, deletes.Load())
	}
}

func TestPollErrorPreservesReasonAndSanitisesBilling(t *testing.T) {
	if got := pollError("failed", json.RawMessage(`{"message":"Generated video rejected by content moderation."}`)).Error(); !strings.Contains(got, "content moderation") {
		t.Fatalf("moderation detail dropped: %q", got)
	}
	if got := pollError("failed", json.RawMessage(`{"message":"Insufficient credits at https://billing.example.test"}`)).Error(); got != radiance.BillingErrorMessage {
		t.Fatalf("billing error not sanitised: %q", got)
	}
	if got := pollError("expired", nil).Error(); got != "cloud video ended with status expired" {
		t.Fatalf("fallback status lost: %q", got)
	}
}

func TestFailedCloudJobRefundsUnlessStudioStopped(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	migrations, _ := fs.Sub(migration, "migrations")
	if err := db.MigratePlugin(ctx, "cloud", migrations); err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(ctx, "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(500)
	}))
	defer srv.Close()
	rc, err := remote.New(srv.URL, "k", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	day := now.Unix() / 86400
	setUsed := func(n int) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO cloud_usage VALUES (?1,?2,?3)
				ON CONFLICT(account_id,day) DO UPDATE SET count=excluded.count`, account.ID, day, n)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	used := func() int {
		t.Helper()
		q, err := (&cloud{db: db, limit: 10}).quota(ctx, account.ID, now)
		if err != nil {
			t.Fatal(err)
		}
		return q.Used
	}
	job := store.Job{ID: 1, AccountID: account.ID, Kind: "image", Provider: store.ProviderCloud,
		Model: "grok-imagine-image", Origin: "chat", CreatedAt: now.UnixMilli(), Request: json.RawMessage(`{"prompt":"a gum tree"}`)}
	runThroughQueue := func(p provider, j store.Job) {
		t.Helper()
		qctx, qcancel := context.WithCancel(ctx)
		hub := events.New()
		files, err := media.New(filepath.Join(t.TempDir(), "studio"), db, hub)
		if err != nil {
			t.Fatal(err)
		}
		q := queue.New(qctx, db, files, hub, map[string]queue.Provider{"cloud.image": p})
		submitted, err := q.Admit(ctx, account, j)
		if err != nil {
			qcancel()
			q.Wait()
			t.Fatal(err)
		}
		for {
			got, err := db.Job(ctx, account.ID, submitted.ID)
			if err != nil {
				t.Fatal(err)
			}
			if got.Status == "failed" {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		qcancel()
		q.Wait()
	}
	account.Access.Features = map[string]bool{"cloudModels": true}

	// A 500 failure while Studio runs refunds the charged generation.
	setUsed(1)
	p := provider{cloud: &cloud{db: db, client: rc, limit: 10}, kind: "image"}
	runThroughQueue(p, job)
	if got := used(); got != 1 {
		t.Fatalf("usage after 500 failure = %d, want 1 (charged + refunded)", got)
	}

	// A job interrupted by Studio stopping keeps its charge so it resumes without losing it.
	setUsed(1)
	started, release := make(chan struct{}), make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		close(started)
		<-release
	}))
	defer slow.Close()
	defer close(release)
	slowClient, err := remote.New(slow.URL, "k", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	stopped, stop := context.WithCancel(ctx)
	stopHub := events.New()
	stopFiles, err := media.New(filepath.Join(t.TempDir(), "studio"), db, stopHub)
	if err != nil {
		t.Fatal(err)
	}
	stopQueue := queue.New(stopped, db, stopFiles, stopHub, map[string]queue.Provider{
		"cloud.image": provider{cloud: &cloud{db: db, client: slowClient, limit: 10}, kind: "image"}})
	if _, err := stopQueue.Admit(ctx, account, job); err != nil {
		t.Fatal(err)
	}
	<-started
	stop()
	stopQueue.Wait()
	if got := used(); got != 2 {
		t.Fatalf("usage after Studio stop = %d, want 2 (charged, not refunded)", got)
	}

	// Uncounted direct composer runs never decrement cloud_usage on failure.
	setUsed(2)
	direct := job
	direct.Origin = store.OriginComposer
	runThroughQueue(p, direct)
	if got := used(); got != 2 {
		t.Fatalf("usage after direct composer failure = %d, want 2", got)
	}

	// A counted job cancelled while it waits never ran, so its charge comes back.
	hub := events.New()
	files, err := media.New(filepath.Join(t.TempDir(), "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	q := queue.New(ctx, db, files, hub, map[string]queue.Provider{"cloud.image": p})
	if _, err := q.Pause(ctx, account.ID, true); err != nil {
		t.Fatal(err)
	}
	waiting, err := q.Admit(ctx, account, job)
	if err != nil || used() != 3 {
		t.Fatalf("waiting job: %v, usage %d, want 3", err, used())
	}
	if cancelled, err := q.Cancel(ctx, account.ID, waiting.ID); err != nil || cancelled.Status != "cancelled" || used() != 2 {
		t.Fatalf("cancelled waiting job: %+v %v, usage %d, want 2", cancelled.Status, err, used())
	}
}
