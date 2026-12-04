package events

import (
	"crypto/rand"
	"encoding/json"
	"sync"
)

const replayCount = 128
const replayBytes = 32 << 20

type Event struct {
	ID   string
	Type string
	Data []byte
}

type entry struct {
	account int64
	event   Event
}

type subscription struct {
	account int64
	events  chan Event
	done    chan struct{}
}

type Hub struct {
	mu       sync.Mutex
	sessions map[string]*subscription
	replay   []entry
	bytes    int
}

func New() *Hub {
	return &Hub{sessions: make(map[string]*subscription)}
}

func (h *Hub) Publish(account int64, kind string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	ev := Event{ID: rand.Text(), Type: kind, Data: data}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.replay = append(h.replay, entry{account, ev})
	h.bytes += len(data)
	for len(h.replay) > replayCount || h.bytes > replayBytes {
		h.bytes -= len(h.replay[0].event.Data)
		h.replay[0] = entry{}
		h.replay = h.replay[1:]
	}
	for key, subscriber := range h.sessions {
		if subscriber.account != account {
			continue
		}
		select {
		case subscriber.events <- ev:
		default:
			h.disconnect(key)
		}
	}
	return nil
}

func (h *Hub) Subscribe(account int64, key, lastID string) ([]Event, <-chan Event, <-chan struct{}, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.disconnect(key)
	s := &subscription{account: account, events: make(chan Event, 8), done: make(chan struct{})}
	h.sessions[key] = s
	var replay []Event
	if lastID != "" {
		found := false
		for _, item := range h.replay {
			if item.account != account {
				continue
			}
			if found {
				replay = append(replay, item.event)
			}
			found = found || item.event.ID == lastID
		}
		if !found {
			replay = []Event{{Type: "reset", Data: []byte("{}")}}
		}
	}
	return replay, s.events, s.done, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.sessions[key] == s {
			h.disconnect(key)
		}
	}
}

func (h *Hub) Disconnect(key string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.disconnect(key)
}

func (h *Hub) disconnect(key string) {
	if subscriber := h.sessions[key]; subscriber != nil {
		close(subscriber.done)
		delete(h.sessions, key)
	}
}
