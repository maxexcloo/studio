package push

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

type Notification struct {
	Title        string `json:"title"`
	Body         string `json:"body"`
	URL          string `json:"url"`
	ThumbnailURL string `json:"thumbnailUrl,omitempty"`
	// Badge is the account's unseen finished-job notifications, set on job notifications.
	Badge int `json:"badge,omitempty"`
	// Tag collapses notifications of one run, such as a batch's jobs or a chat's replies, into one.
	Tag string `json:"tag,omitempty"`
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
	// Reason is why Apple refused it.
	Reason string
	Status int
}

type Sender func(context.Context, Subscription, Notification) (Result, error)

// client refuses redirects; each delivery's context sets the deadline.
var client = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// Plugin is Push, on unless studio.yaml turns it off.
type Plugin struct{}

func (Plugin) Description() string { return "Notifies browsers and phones when work finishes." }

func (Plugin) On() bool { return true }

// settings are Apple's, for the native app. Browsers need none.
type settings struct {
	KeyEnv string `yaml:"apns-key-env" doc:"Environment variable holding the Apple push key (.p8) for the native app." example:"STUDIO_PUSH_APNS_KEY"`
	KeyID  string `yaml:"apns-key-id" doc:"The Apple push key's ID." example:"ABC123DEFG" app:"true"`
	TeamID string `yaml:"apns-team-id" doc:"The Apple team the push key belongs to." example:"DEF123GHIJ" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

func (s *Service) notificationsTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Changes json.RawMessage `json:"changes"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	prefs, err := s.records.preferences(ctx, a.ID)
	if err != nil || len(args.Changes) == 0 {
		return prefs, err
	}
	if err := json.Unmarshal(args.Changes, &prefs); err != nil {
		return nil, plugin.ToolError{Message: "Give each notification as true or false"}
	}
	return prefs, s.records.setPreferences(ctx, a.ID, prefs)
}

func (Plugin) Configure(services plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	s := newService(services.DataDir, services.PublicURL, services.Store, services.Connected)
	s.singleUser = services.SingleUser
	if cfg.KeyEnv != "" {
		key, err := plugin.Env("apns-key-env", cfg.KeyEnv)
		if err != nil {
			return plugin.Contribution{}, err
		}
		if cfg.KeyID == "" || cfg.TeamID == "" {
			return plugin.Contribution{}, errors.New("apns-key-env: also set apns-key-id and apns-team-id")
		}
		if s.apns, err = apnsTransport(cfg, key, client.Do, time.Now); err != nil {
			return plugin.Contribution{}, fmt.Errorf("%s: %w", cfg.KeyEnv, err)
		}
	}
	chatOn, dreamOn := services.Enabled("chat"), services.Enabled("dream")
	props := []string{`"jobDone":{"type":"boolean"}`, `"jobFailed":{"type":"boolean"}`}
	about := []string{"a job done or failed"}
	if chatOn {
		props = append([]string{`"chatReply":{"type":"boolean"}`}, props...)
		about = append([]string{"a chat reply"}, about...)
	}
	if dreamOn {
		props = append(props, `"dreamQuota":{"type":"boolean"}`, `"dreamPaused":{"type":"boolean"}`)
		about = append(about, "Dream's limit reached", "Dream paused")
	}
	var desc string
	if len(about) == 1 {
		desc = about[0]
	} else {
		desc = strings.Join(about[:len(about)-1], ", ") + " or " + about[len(about)-1]
	}
	return plugin.Contribution{Init: s.init, Observe: s.observers(chatOn, dreamOn), Tasks: []func(context.Context){s.Run},
		Tools: map[string]plugin.Tool{
			"notifications": {Title: "Notifications", Mutates: true, Call: s.notificationsTool, InputSchema: plugin.Schema(`
"changes":{"type":"object","additionalProperties":false,"description":"The notifications to turn on or off; others keep their setting. Leave out to read them.","properties":{
`+strings.Join(props, ",")+`}}`, ""),
				Description: "Read or change which events notify the user's browsers and phones: " + desc + "."},
		},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/key", Handler: plugin.Raw[plugin.None, PublicKey]("json", s.key)},
			{Method: "POST", Path: "/seen", Handler: plugin.Handle(s.seen)},
			{Method: "GET", Path: "/subscriptions", Handler: plugin.Handle(s.devices)},
			{Method: "POST", Path: "/subscriptions", Handler: plugin.HandleStatus(http.StatusCreated, s.subscribe)},
			{Method: "POST", Path: "/subscriptions/app", Handler: plugin.HandleStatus(http.StatusCreated, s.subscribeApp)},
			{Method: "DELETE", Path: "/subscriptions/{id}", Handler: plugin.Handle(s.unsubscribe)},
			{Method: "GET", Path: "/preferences", Handler: plugin.Handle(s.preferences)},
			{Method: "PUT", Path: "/preferences", Handler: plugin.Handle(s.setPreferences)},
		},
	}, nil
}

type Service struct {
	Key     PublicKey
	dir     string
	contact string
	db      *store.Store
	records records
	// connected reports whether an account has an open event stream.
	connected  func(account int64) bool
	singleUser bool
	send       Sender
	// apns sends to the native app; nil without Apple's key.
	apns       Sender
	pending    chan pending
	dreamMu    sync.Mutex
	dreamState map[int64]string
}

func newService(dir, contact string, db *store.Store, connected func(int64) bool) *Service {
	return &Service{dir: dir, contact: contact, db: db, records: records{db}, connected: connected, pending: make(chan pending, 128), dreamState: make(map[int64]string)}
}

// init loads Web Push's keys from the data directory, making them the first time.
func (s *Service) init(context.Context) error {
	keys, err := loadKeys(s.dir)
	if err != nil {
		return err
	}
	contact := s.contact
	if !strings.HasPrefix(contact, "https://") {
		contact = "https://localhost"
	}
	s.Key, s.send = PublicKey{PublicKey: keys.Public}, transport(keys, contact, client)
	return nil
}

// observers turn the events Push tells of into notifications.
func (s *Service) observers(chatOn, dreamOn bool) map[string]func(int64, any) {
	out := map[string]func(int64, any){
		store.JobDone.Name():   func(account int64, value any) { s.job(account, "job.done", value) },
		store.JobFailed.Name(): func(account int64, value any) { s.job(account, "job.failed", value) },
		// Only administrators hear of a model paused after repeated failures.
		queue.ModelsPaused.Name(): s.paused,
	}
	if dreamOn {
		out[plugin.DreamStateChanged.Name()] = s.dream
	}
	if chatOn {
		out[plugin.ChatTurnEnded.Name()] = s.chat
	}
	return out
}

func transport(keys keys, subject string, httpClient webpush.HTTPClient) Sender {
	return func(ctx context.Context, sub Subscription, message Notification) (Result, error) {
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
	// Dream's background work reports through its own notices, and a failure Studio retries by
	// itself reports only if the retry fails too.
	if !ok || job.Background() || job.RetryAt != 0 {
		return
	}
	gallery := "/images"
	switch job.Kind {
	case "video":
		gallery = "/videos"
	case "audio":
		gallery = "/audio"
	}
	msg := Notification{Title: "Generation Failed", Body: "Open Studio to check this job.", URL: fmt.Sprintf("%s?job=%d", gallery, job.ID), Tag: fmt.Sprintf("%s-%d", kind, job.GroupID)}
	if kind == "job.done" {
		msg.Title, msg.Body, msg.URL = "Generation Finished", "Your generation is ready in Studio.", gallery
		if len(job.ResultIDs) > 0 {
			msg.URL = fmt.Sprintf("%s/%d", gallery, job.ResultIDs[0])
			if job.Kind != "audio" {
				msg.ThumbnailURL = fmt.Sprintf("/api/media/%d/thumb", job.ResultIDs[0])
			}
		}
	}
	s.enqueue(pending{account, kind, msg})
}

func (s *Service) dream(account int64, value any) {
	state, ok := value.(plugin.DreamState)
	if !ok || state.Status == "" {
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
		s.enqueue(pending{account, "dream.quota_reached", Notification{Title: "Dream Limit Reached", Body: limitReason(state), URL: "/dream"}})
	case "paused":
		s.enqueue(pending{account, "dream.paused", Notification{Title: "Dream Paused", Body: "Open Dream to check or resume it.", URL: "/dream"}})
	}
}

// limitReason is why Dream waits and, where known, when it resumes, as its page says it.
func limitReason(state plugin.DreamState) string {
	if state.ResumesAt == 0 {
		return state.Error
	}
	return state.Error + " · Resumes " + time.UnixMilli(state.ResumesAt).Format("Mon 2 Jan, 15:04")
}

// chat tells of a chat reply that finished; a stopped or failed one says nothing.
func (s *Service) chat(account int64, value any) {
	turn, ok := value.(plugin.ChatTurn)
	if !ok || turn.Status != "idle" || turn.ConversationID == "" {
		return
	}
	body := cmp.Or(turn.Title, "Your chat has a new reply.")
	s.enqueue(pending{account, "chat.reply", Notification{Title: "Reply Ready", Body: body, URL: "/chat/" + turn.ConversationID, Tag: "chat-" + turn.ConversationID}})
}

// paused tells an administrator of a model just paused after repeated failures.
func (s *Service) paused(account int64, value any) {
	state, ok := value.(queue.PausedModels)
	if !ok || state.Tripped == "" {
		return
	}
	s.enqueue(pending{account, "models.paused", Notification{Title: "Model Paused",
		Body: state.Tripped + " kept failing, so its work waits. Resume it in Administration › Workers.", URL: "/administration/workers", Tag: "models-paused"}})
}

// enqueue skips accounts with an open event stream: an open app shows the event itself.
func (s *Service) enqueue(item pending) {
	if s.connected(item.account) {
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
	if s.connected(item.account) {
		return
	}
	if _, err := s.db.EnabledAccount(ctx, item.account); err != nil {
		return
	}
	prefs, err := s.records.preferences(ctx, item.account)
	if err != nil {
		return
	}
	on := map[string]bool{"chat.reply": prefs.ChatReply, "job.done": prefs.JobDone, "job.failed": prefs.JobFailed, "dream.quota_reached": prefs.DreamQuota, "dream.paused": prefs.DreamPaused,
		"models.paused": prefs.JobFailed}
	if !on[item.kind] {
		return
	}
	devices, err := s.records.list(ctx, item.account)
	if err != nil || len(devices) == 0 {
		return
	}
	if strings.HasPrefix(item.kind, "job.") {
		if item.message.Badge, err = s.records.addUnread(ctx, item.account); err != nil {
			return
		}
	}
	for _, device := range devices {
		if ctx.Err() != nil || s.connected(item.account) {
			return
		}
		send := s.send
		if device.Environment != "" {
			send = s.apns
		}
		// An app registered before Apple's key was taken away waits for it to return.
		if send == nil {
			continue
		}
		request, cancel := context.WithTimeout(ctx, 8*time.Second)
		result, err := send(request, device, item.message)
		cancel()
		if err == nil && result.Expired {
			if err = s.records.expire(ctx, item.account, device); err != nil && ctx.Err() == nil {
				slog.Warn("Studio could not remove an expired Push subscription")
			}
		} else if ctx.Err() == nil && (err != nil || result.Status < 200 || result.Status >= 300) {
			slog.Warn("Studio Push delivery failed", "status", result.Status, "reason", result.Reason)
		}
	}
}
