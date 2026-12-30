package listing

import (
	"container/list"
	"sync"
)

// recent keeps the most recently read values, evicting the least recently read.
type recent[V any] struct {
	mu    sync.Mutex
	limit int
	use   *list.List
	items map[string]*list.Element
}

type entry[V any] struct {
	key   string
	value V
}

func newRecent[V any](limit int) *recent[V] {
	return &recent[V]{limit: limit, use: list.New(), items: map[string]*list.Element{}}
}

func (r *recent[V]) get(key string) (V, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if e, ok := r.items[key]; ok {
		r.use.MoveToFront(e)
		return e.Value.(entry[V]).value, true
	}
	var zero V
	return zero, false
}

func (r *recent[V]) put(key string, value V) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if e, ok := r.items[key]; ok {
		r.use.Remove(e)
	}
	r.items[key] = r.use.PushFront(entry[V]{key, value})
	if r.use.Len() > r.limit {
		oldest := r.use.Back()
		r.use.Remove(oldest)
		delete(r.items, oldest.Value.(entry[V]).key)
	}
}

// revised is a value computed from an account's media at a media revision.
type revised[V any] struct {
	revision int64
	value    V
}
