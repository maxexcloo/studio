package events

import (
	"maps"
	"reflect"
	"slices"
)

// Kind is an event's name and the payload everything that publishes or observes it shares.
type Kind[T any] struct{ name string }

var kinds = map[string]reflect.Type{}

// Of declares an event, once, in a package variable. A plugin's starts with its ID.
func Of[T any](name string) Kind[T] {
	if kinds[name] != nil {
		panic("events: " + name + " is declared twice")
	}
	kinds[name] = reflect.TypeFor[T]()
	return Kind[T]{name}
}

// Name is the event's name on the wire.
func (k Kind[T]) Name() string { return k.name }

// Publish sends the event to an account through a hub's Publish.
func (k Kind[T]) Publish(publish func(int64, string, any) error, account int64, payload T) error {
	return publish(account, k.name, payload)
}

// Observe registers a local consumer. Callbacks must return promptly and may publish later.
func (k Kind[T]) Observe(h *Hub, notify func(int64, T)) {
	h.Observe(k.name, func(account int64, payload any) { notify(account, payload.(T)) })
}

// Kinds lists every declared event by name, for cmd/studiocontract.
func Kinds() ([]string, map[string]reflect.Type) {
	return slices.Sorted(maps.Keys(kinds)), kinds
}
