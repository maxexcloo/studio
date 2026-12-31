package push

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func testSubscription(t *testing.T, id string) Subscription {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	req := SubscribeRequest{DeviceID: id, Label: "iPhone", Subscription: BrowserSubscription{
		Endpoint: "https://web.push.apple.com/" + id, Keys: BrowserKeys{
			Auth:   base64.RawURLEncoding.EncodeToString(make([]byte, 16)),
			P256DH: base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()),
		},
	}}
	sub, err := req.Record()
	if err != nil {
		t.Fatal(err)
	}
	return sub
}

func TestBackgroundDeliveryAndPreferences(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rec := records{db}
	owner, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.Accounts.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	sub := testSubscription(t, "fixture-phone")
	if _, err = rec.save(ctx, owner.ID, sub); err != nil {
		t.Fatal(err)
	}
	if _, err = rec.save(ctx, other.ID, testSubscription(t, "fixture-other")); err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	var sent []Notification
	status := http.StatusCreated
	s := newService(dir, "https://studio.example", db, hub.HasConnections)
	if err := s.init(ctx); err != nil {
		t.Fatal(err)
	}
	for event, observe := range s.observers(true, true) {
		hub.Observe(event, observe)
	}
	s.send = func(_ context.Context, device Subscription, msg Notification) (Result, error) {
		if device.ID != sub.ID {
			t.Fatalf("delivery crossed accounts: %s", device.ID)
		}
		sent = append(sent, msg)
		return Result{Expired: status == http.StatusGone, Status: status}, nil
	}
	publish := func(kind string, v any) {
		t.Helper()
		if err := hub.Publish(owner.ID, kind, v); err != nil {
			t.Fatal(err)
		}
	}
	flush := func() {
		t.Helper()
		select {
		case item := <-s.pending:
			s.deliver(ctx, item)
		default:
			t.Fatal("expected a queued notification")
		}
	}
	empty := func() {
		t.Helper()
		select {
		case item := <-s.pending:
			t.Fatalf("unexpected queued notification: %+v", item)
		default:
		}
	}
	job := jobs.Job{ID: 20, Kind: "image", ResultIDs: []int64{90}}
	publish("job.done", job)
	flush()
	if len(sent) != 0 {
		t.Fatalf("a new account should hear about nothing until it chooses: %+v", sent)
	}
	prefs := Preferences{ChatReply: true, JobDone: true, JobFailed: true, DreamQuota: true, DreamPaused: true}
	if err = rec.setPreferences(ctx, owner.ID, prefs); err != nil {
		t.Fatal(err)
	}
	publish("job.done", job)
	flush()
	if len(sent) != 1 || sent[0].URL != "/images/90" || sent[0].Badge != 1 {
		t.Fatalf("an account should hear about the finished generations it asked for: %+v", sent)
	}
	publish("job.done", jobs.Job{ID: 23, Kind: "audio", ResultIDs: []int64{92}})
	flush()
	if len(sent) != 2 || sent[1].URL != "/videos/92" || sent[1].ThumbnailURL != "" {
		t.Fatalf("audio notification should open on Videos without a thumbnail: %+v", sent)
	}
	publish("job.done", jobs.Job{ID: 21, Kind: "image", Origin: "dream", ResultIDs: []int64{91}})
	empty()
	sent = nil
	if err = rec.clearUnread(ctx, owner.ID); err != nil {
		t.Fatal(err)
	}
	_, _, _, _, unsubscribe := hub.Subscribe(owner.ID, "fixture-live", "")
	publish("job.done", job)
	empty()
	unsubscribe()
	_, _, _, _, disconnectOther := hub.Subscribe(other.ID, "other-live", "")
	defer disconnectOther()
	publish("job.done", job)
	flush()
	if len(sent) != 1 || sent[0].URL != "/images/90" || sent[0].ThumbnailURL != "/api/media/90/thumb" {
		t.Fatalf("bad job notification: %+v", sent)
	}
	publish("job.failed", jobs.Job{ID: 22, Kind: "image", RetryAt: 1})
	empty()
	publish("job.failed", job)
	flush()
	if len(sent) != 2 || sent[1].ThumbnailURL != "" || sent[1].Title != "Generation Failed" || sent[1].URL != "/images?job=20" {
		t.Fatalf("bad failure notification: %+v", sent)
	}
	if sent[0].Badge != 1 || sent[1].Badge != 2 {
		t.Fatalf("finished jobs did not count towards the badge: %+v", sent)
	}
	if err = rec.clearUnread(ctx, owner.ID); err != nil {
		t.Fatal(err)
	}
	resets := time.Date(2030, 1, 4, 9, 30, 0, 0, time.Local)
	for _, state := range []plugin.DreamState{
		{Status: "quota_reached", Error: "Waiting for the Cloud Quota to Reset", ResumesAt: resets.UnixMilli()}, {Status: "paused"}} {
		publish("dream.state", state)
		flush()
		publish("dream.state", state)
		empty()
	}
	if len(sent) != 4 || sent[2].Body != "Waiting for the Cloud Quota to Reset · Resumes Fri 4 Jan, 09:30" || sent[2].URL != "/dream" || sent[3].Title != "Dream Paused" ||
		sent[2].Badge != 0 {
		t.Fatalf("bad Dream notifications: %+v", sent)
	}
	publish("chat.turn", plugin.ChatTurn{ConversationID: "c1", Status: "idle", Title: "Lighthouse Ideas"})
	flush()
	publish("chat.turn", plugin.ChatTurn{ConversationID: "c1", Status: "stopped", Title: "Lighthouse Ideas"})
	empty()
	if len(sent) != 5 || sent[4].Title != "Reply Ready" || sent[4].Body != "Lighthouse Ideas" || sent[4].URL != "/chat/c1" || sent[4].Badge != 0 {
		t.Fatalf("bad chat notification: %+v", sent)
	}
	status = http.StatusGone
	publish("job.done", job)
	flush()
	if sent[5].Badge != 1 {
		t.Fatalf("seen notifications still counted: %d", sent[5].Badge)
	}
	subs, err := rec.list(ctx, owner.ID)
	if err != nil || len(subs) != 0 {
		t.Fatalf("gone device retained: %v %v", subs, err)
	}
	subs, err = rec.list(ctx, other.ID)
	if err != nil || len(subs) != 1 {
		t.Fatalf("other account's device was removed: %v %v", subs, err)
	}
}

type clientFunc func(*http.Request) (*http.Response, error)

func (f clientFunc) Do(r *http.Request) (*http.Response, error) { return f(r) }

func TestVAPIDKeysPersistAndTransportEncrypts(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	pair, err := loadKeys(dir)
	if err != nil {
		t.Fatal(err)
	}
	persisted, err := loadKeys(dir)
	if err != nil || pair != persisted {
		t.Fatalf("VAPID key did not persist: %v", err)
	}
	info, err := os.Stat(filepath.Join(dir, "studio-vapid.json"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("VAPID key file mode %s", info.Mode())
	}

	send := transport(pair, "https://studio.example", clientFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "POST" || r.URL.Host != "web.push.apple.com" || r.Header.Get("Content-Encoding") != "aes128gcm" ||
			!strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") || r.Header.Get("TTL") != "600" {
			t.Fatal("unexpected Web Push request headers")
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || len(body) < 100 || strings.Contains(string(body), "fixture notification") {
			t.Fatal("Web Push data was not encrypted")
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	}))
	result, err := send(t.Context(), testSubscription(t, "fixture-phone"), Notification{Title: "fixture notification", URL: "/images/1"})
	if err != nil || result != (Result{Status: http.StatusCreated}) {
		t.Fatalf("fake Web Push returned %+v %v", result, err)
	}
}

// Signing a device out from elsewhere ends its notifications, and leaves the others'.
func TestNotificationsEndWithTheirSession(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testsqlite.OpenStore(t)
	rec := records{db}
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"fixture-phone", "fixture-laptop", "fixture-tablet"} {
		if err := db.Accounts.SaveSession(ctx, a.ID, "session-"+id, id); err != nil {
			t.Fatal(err)
		}
		sub := testSubscription(t, id)
		sub.Session = "session-" + id
		if _, err := rec.save(ctx, a.ID, sub); err != nil {
			t.Fatal(err)
		}
	}
	// A single-user Studio's devices belong to no session.
	if _, err := rec.save(ctx, a.ID, testSubscription(t, "fixture-single")); err != nil {
		t.Fatal(err)
	}
	left := func(want ...string) {
		t.Helper()
		devices, err := rec.list(ctx, a.ID)
		var got []string
		for _, device := range devices {
			got = append(got, device.ID)
		}
		if slices.Sort(got); err != nil || !slices.Equal(got, want) {
			t.Fatalf("devices %v, want %v: %v", got, want, err)
		}
	}
	sessions, err := db.Accounts.SessionDevices(ctx, a.ID, "session-fixture-laptop")
	if err != nil {
		t.Fatal(err)
	}
	for _, session := range sessions {
		if session.UserAgent == "fixture-phone" {
			if _, err := db.Accounts.RevokeSessionDevice(ctx, a.ID, session.ID); err != nil {
				t.Fatal(err)
			}
		}
	}
	left("fixture-laptop", "fixture-single", "fixture-tablet")
	if _, err := db.Accounts.RevokeOtherSessions(ctx, a.ID, "session-fixture-laptop"); err != nil {
		t.Fatal(err)
	}
	left("fixture-laptop", "fixture-single")
}
