package push

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store"
)

type Notification struct {
	Title        string `json:"title"`
	Body         string `json:"body"`
	URL          string `json:"url"`
	ThumbnailURL string `json:"thumbnailUrl,omitempty"`
	// Badge is the account's unseen finished-job notifications, set on job notifications.
	Badge int `json:"badge,omitempty"`
}

type PublicKey struct {
	PublicKey string `json:"publicKey"`
}

type pending struct {
	account int64
	kind    string
	message Notification
}

// Result reports a delivery; Expired means the provider confirmed the destination is gone.
type Result struct {
	Expired bool
	Reason  string
	Status  int
}

type Sender func(context.Context, store.PushSubscription, Notification) (Result, error)

// client refuses redirects; each delivery's context sets the deadline.
var client = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type Service struct {
	Key        PublicKey
	db         *store.Store
	hub        *events.Hub
	send       Sender
	apns       Sender
	pending    chan pending
	dreamMu    sync.Mutex
	dreamState map[int64]string
}

// New delivers Web Push with keys kept in dir, and APNs when apns is set.
func New(dir, publicURL string, apns *APNS, db *store.Store, hub *events.Hub) (*Service, error) {
	keys, err := loadKeys(dir)
	if err != nil {
		return nil, err
	}
	contact := publicURL
	if !strings.HasPrefix(contact, "https://") {
		contact = "https://localhost"
	}
	s := &Service{Key: PublicKey{PublicKey: keys.Public}, db: db, hub: hub, send: transport(keys, contact, client),
		pending: make(chan pending, 128), dreamState: make(map[int64]string)}
	if apns != nil {
		if s.apns, err = apnsTransport(*apns, client.Do, time.Now); err != nil {
			return nil, err
		}
	}
	for _, kind := range []string{"job.done", "job.failed"} {
		hub.Observe(kind, func(account int64, value any) { s.job(account, kind, value) })
	}
	hub.Observe("dream.state", s.dream)
	return s, nil
}

func (s *Service) APNSEnabled() bool { return s.apns != nil }

func transport(keys keys, subject string, httpClient webpush.HTTPClient) Sender {
	return func(ctx context.Context, sub store.PushSubscription, message Notification) (Result, error) {
		if !validEndpoint(sub.Endpoint) {
			return Result{Expired: true, Status: http.StatusGone}, nil
		}
		data, err := json.Marshal(message)
		if err != nil {
			return Result{}, err
		}
		res, err := webpush.SendNotificationWithContext(ctx, data, &webpush.Subscription{Endpoint: sub.Endpoint,
			Keys: webpush.Keys{Auth: sub.Auth, P256dh: sub.P256DH}},
			&webpush.Options{HTTPClient: httpClient, Subscriber: subject, VAPIDPrivateKey: keys.Private, VAPIDPublicKey: keys.Public,
				TTL: 600, RecordSize: 1024})
		if err != nil {
			return Result{}, err
		}
		res.Body.Close()
		return Result{Expired: res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone, Status: res.StatusCode}, nil
	}
}

func (s *Service) job(account int64, kind string, value any) {
	job, ok := value.(store.Job)
	if !ok {
		return
	}
	msg := Notification{Title: "Generation failed", Body: "Open Studio to review this job.", URL: fmt.Sprintf("/jobs/%d", job.ID)}
	if kind == "job.done" {
		msg.Title, msg.Body = "Generation finished", "Your generation is ready in Studio."
		if len(job.ResultIDs) > 0 {
			msg.ThumbnailURL = fmt.Sprintf("/api/media/%d/thumb", job.ResultIDs[0])
		}
	}
	s.enqueue(pending{account, kind, msg})
}

func (s *Service) dream(account int64, value any) {
	raw, err := json.Marshal(value)
	if err != nil {
		return
	}
	var state struct{ Status string }
	if json.Unmarshal(raw, &state) != nil || state.Status == "" {
		return
	}
	s.dreamMu.Lock()
	previous := s.dreamState[account]
	s.dreamState[account] = state.Status
	s.dreamMu.Unlock()
	if previous == state.Status {
		return
	}
	switch state.Status {
	case "quota_reached":
		s.enqueue(pending{account, "dream.quota_reached", Notification{Title: "Dream quota reached", Body: "Open Dream to check your daily allowance.", URL: "/dream"}})
	case "paused":
		s.enqueue(pending{account, "dream.paused", Notification{Title: "Dream paused", Body: "Open Dream to review or resume your stream.", URL: "/dream"}})
	}
}

// enqueue skips accounts with an open event stream: an open app shows the event itself.
func (s *Service) enqueue(item pending) {
	if s.hub.HasConnections(item.account) {
		return
	}
	select {
	case s.pending <- item:
	default:
		slog.Warn("Studio Push delivery queue is full")
	}
}

func (s *Service) Run(ctx context.Context) {
	var workers sync.WaitGroup
	for range 2 {
		workers.Go(func() {
			for ctx.Err() == nil {
				select {
				case <-ctx.Done():
					return
				case item := <-s.pending:
					s.deliver(ctx, item)
				}
			}
		})
	}
	workers.Wait()
}

func (s *Service) deliver(ctx context.Context, item pending) {
	if s.hub.HasConnections(item.account) {
		return
	}
	if _, err := s.db.EnabledAccount(ctx, item.account); err != nil {
		return
	}
	prefs, err := s.db.PushPreferences(ctx, item.account)
	if err != nil {
		return
	}
	on := map[string]bool{"job.done": prefs.JobDone, "job.failed": prefs.JobFailed, "dream.quota_reached": prefs.DreamQuota, "dream.paused": prefs.DreamPaused}
	if !on[item.kind] {
		return
	}
	devices, err := s.db.PushSubscriptions(ctx, item.account)
	if err != nil || len(devices) == 0 {
		return
	}
	if strings.HasPrefix(item.kind, "job.") {
		if item.message.Badge, err = s.db.AddPushUnread(ctx, item.account); err != nil {
			return
		}
	}
	for _, device := range devices {
		if ctx.Err() != nil || s.hub.HasConnections(item.account) {
			return
		}
		sender := s.send
		if device.Provider == store.PushAPNS {
			sender = s.apns
		}
		if sender == nil {
			continue
		}
		request, cancel := context.WithTimeout(ctx, 8*time.Second)
		result, err := sender(request, device, item.message)
		cancel()
		if err == nil && result.Expired {
			if err = s.db.ExpirePushSubscription(ctx, item.account, device); err != nil && ctx.Err() == nil {
				slog.Warn("Studio could not remove an expired Push subscription")
			}
		} else if ctx.Err() == nil && (err != nil || result.Status < 200 || result.Status >= 300) {
			slog.Warn("Studio Push delivery failed", "provider", device.Provider, "status", result.Status, "reason", result.Reason)
		}
	}
}
