// Package answering gets a reply out of a model: it sends the messages, shows what the reply waits for until the
// model begins, waits out a card with no room and says which failures are worth another try.
package answering

import "github.com/maxexcloo/studio/internal/assistant"

// Service has models answer.
type Service struct {
	*assistant.Service
	shows Shows
}

// Shows puts what a reply waits for on its conversation, or clears it, and says what is there.
type Shows interface {
	Wait(account int64, conversation, why string)
	WaitsFor(conversation string) string
}

func New(a *assistant.Service, shows Shows) *Service { return &Service{a, shows} }
