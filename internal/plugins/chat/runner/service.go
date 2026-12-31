// Package runner runs the tool calls a chat's reply makes or its person runs again. A generate call's prompts
// queue as each is ready, as one run, which gets its name afterwards where the call gave none.
package runner

import (
	"sync"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
)

// Service runs the calls. Chat has one, for the batches under way.
type Service struct {
	*assistant.Service
	conversations *conversations.Service
	calls         *calls.Service
	writer        *writer.Service
	wg            sync.WaitGroup
	// mu guards batches and follows.
	mu sync.Mutex
	// batches are the generate calls whose prompts are queueing one by one, by conversation.
	batches map[string]*Batch
	// follows are the pictures the latest runs of one person follow, by conversation.
	follows map[string]follow
}

func New(a *assistant.Service, c *conversations.Service, k *calls.Service, w *writer.Service) *Service {
	return &Service{Service: a, conversations: c, calls: k, writer: w, batches: map[string]*Batch{}, follows: map[string]follow{}}
}

// Wait returns once what calls left running has ended, which only a turn starts.
func (s *Service) Wait() { s.wg.Wait() }
