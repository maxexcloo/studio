package store

import (
	"container/list"
	"sync"
)

// orders keeps the most recently read seeded orders, evicting the least recently read.
type orders struct {
	mu    sync.Mutex
	limit int
	use   *list.List
	items map[string]*list.Element
}

type order struct {
	key string
	ids []int64
}

func newOrders(limit int) *orders {
	return &orders{limit: limit, use: list.New(), items: map[string]*list.Element{}}
}

func (o *orders) get(key string) ([]int64, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if e, ok := o.items[key]; ok {
		o.use.MoveToFront(e)
		return e.Value.(order).ids, true
	}
	return nil, false
}

func (o *orders) put(key string, ids []int64) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if e, ok := o.items[key]; ok {
		o.use.Remove(e)
	}
	o.items[key] = o.use.PushFront(order{key, ids})
	if o.use.Len() > o.limit {
		oldest := o.use.Back()
		o.use.Remove(oldest)
		delete(o.items, oldest.Value.(order).key)
	}
}
