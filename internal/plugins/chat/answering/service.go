// Package answering has a conversation's model reply, held as the queue holds a job, batches what it streams and says
// which failures are worth another try. internal/llm/conversing sends the messages and waits.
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
