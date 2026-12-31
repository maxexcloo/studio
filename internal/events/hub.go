// Package events tells an account's open screens, and Studio's own parts, that something changed. Each kind of
// event is declared once with the payload it carries.
package events

import (
	"crypto/rand"
	"encoding/json"
	"sync"
	"time"
)

// Heartbeat keeps a stream open; Reset has the browser reread everything, since its replay is gone.
var (
	Heartbeat = Of[struct{}]("heartbeat")
	Reset     = Of[struct{}]("reset")
)

const replayCount = 128

// liveOnly are frequent progress events that later saved events supersede, so they reach open
// streams without crowding the replay a reconnecting stream resumes from. One whose payload says it
// is the Last is replayed all the same, so what missed it doesn't show progress for good.
var liveOnly = map[string]bool{"chat.delta": true, "chat.thinking": true, "descriptions.progress": true, "job.partial": true,
	"job.step": true, "library.download": true, "model.loading": true, "model.waiting": true}

func live(kind string, value any) bool {
	ends, ok := value.(interface{ Last() bool })
	return liveOnly[kind] && !(ok && ends.Last())
}

type Event struct {
	ID   string
	Type string
	Data []byte
}

type subscription struct {
	session string
	events  chan Event
	done    chan struct{}
}

type feed struct {
	connections map[string]*subscription
	replay      []Event
	next        int
	start       string
	cursor      string
	published   time.Time
}

func (f *feed) after(id string) []Event {
	if id == "" {
		return nil
	}
	var replay []Event
	found := id == f.start
	for i := range f.replay {
		ev := f.replay[(f.next+i)%len(f.replay)]
		if found {
			replay = append(replay, ev)
		}
		found = found || ev.ID == id
	}
	if !found {
		return []Event{{ID: f.cursor, Type: Reset.name, Data: []byte("{}")}}
	}
	return replay
}

func (f *feed) disconnect(id string) {
	if s := f.connections[id]; s != nil {
		close(s.done)
		delete(f.connections, id)
	}
}

type Hub struct {
	mu        sync.Mutex
	feeds     map[int64]*feed
	observers map[string][]func(int64, any)
	closed    bool
}

func New() *Hub {
	return &Hub{feeds: make(map[int64]*feed), observers: make(map[string][]func(int64, any))}
}

// account is called with mu held.
func (h *Hub) account(id int64) *feed {
	f := h.feeds[id]
	if f == nil {
		cursor := rand.Text()
		f = &feed{connections: make(map[string]*subscription), start: cursor, cursor: cursor}
		h.feeds[id] = f
	}
	return f
}

// Observe registers a local consumer. Callbacks must return promptly and may publish later.
func (h *Hub) Observe(kind string, notify func(int64, any)) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.observers[kind] = append(h.observers[kind], notify)
}

// Publish sends an event to the account's screens and to observers; a payload whose Unseen says so
// goes to observers alone.
func (h *Hub) Publish(account int64, kind string, value any) error {
	if hidden, ok := value.(interface{ Unseen() bool }); ok && hidden.Unseen() {
		return h.Tell(account, kind, value)
	}
	if live(kind, value) {
		h.mu.Lock()
		f := h.feeds[account]
		hasConn := f != nil && len(f.connections) > 0
		notify := h.observers[kind]
		h.mu.Unlock()
		if !hasConn && len(notify) == 0 {
			return nil
		}
		if hasConn {
			data, err := json.Marshal(value)
			if err != nil {
				return err
			}
			h.mu.Lock()
			if f = h.feeds[account]; f != nil && len(f.connections) > 0 {
				// It carries the last replayable ID, so a stream resumes from there.
				ev := Event{ID: f.cursor, Type: kind, Data: data}
				for id, subscriber := range f.connections {
					select {
					case subscriber.events <- ev:
					default:
						f.disconnect(id)
					}
				}
			}
			h.mu.Unlock()
		}
		for _, observer := range notify {
			observer(account, value)
		}
		return nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	ev := Event{ID: rand.Text(), Type: kind, Data: data}
	h.mu.Lock()
	f := h.account(account)
	switch {
	case len(f.replay) < replayCount:
		f.cursor = ev.ID
		f.published = time.Now()
		f.replay = append(f.replay, ev)
	default:
		f.cursor = ev.ID
		f.published = time.Now()
		f.start = f.replay[f.next].ID
		f.replay[f.next] = ev
		f.next = (f.next + 1) % replayCount
	}
	for id, subscriber := range f.connections {
		select {
		case subscriber.events <- ev:
		default:
			f.disconnect(id)
		}
	}
	notify := h.observers[kind]
	h.mu.Unlock()
	for _, observer := range notify {
		observer(account, value)
	}
	return nil
}

// Tell sends an event to observers alone, for one whose change screens learn from another event.
func (h *Hub) Tell(account int64, kind string, value any) error {
	h.mu.Lock()
	notify := h.observers[kind]
	h.mu.Unlock()
	for _, observer := range notify {
		observer(account, value)
	}
	return nil
}

func (h *Hub) Subscribe(account int64, session, lastID string) (string, []Event, <-chan Event, <-chan struct{}, func()) {
	id := rand.Text()
	h.mu.Lock()
	defer h.mu.Unlock()
	s := &subscription{session: session, events: make(chan Event, replayCount), done: make(chan struct{})}
	if h.closed {
		close(s.done)
		return "", nil, s.events, s.done, func() {}
	}
	f := h.account(account)
	f.connections[id] = s
	return f.cursor, f.after(lastID), s.events, s.done, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		f.disconnect(id)
	}
}

// PublishedSince reports whether account has had a replayable event since t.
func (h *Hub) PublishedSince(account int64, t time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[account]
	return f != nil && f.published.After(t)
}

func (h *Hub) HasConnections(account int64) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[account]
	return !h.closed && f != nil && len(f.connections) > 0
}

func (h *Hub) Disconnect(session string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, f := range h.feeds {
		for id, s := range f.connections {
			if s.session == session {
				f.disconnect(id)
			}
		}
	}
}

func (h *Hub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for _, f := range h.feeds {
		for id := range f.connections {
			f.disconnect(id)
		}
	}
}

func (h *Hub) DisconnectAccount(account int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if f := h.feeds[account]; f != nil {
		for id := range f.connections {
			f.disconnect(id)
		}
	}
}

// DeleteAccount disconnects any open streams for account and drops its replay feed.
func (h *Hub) DeleteAccount(account int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if f := h.feeds[account]; f != nil {
		for id := range f.connections {
			f.disconnect(id)
		}
		delete(h.feeds, account)
	}
}
