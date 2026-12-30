// Package conversations keeps Chat's conversations and their messages: what is stored of them, the events that
// tell open threads of a change, and what a running reply shows on one, which only lasts while it runs.
//
// A conversation's messages form a tree, as an edited message or a reply written again is another version
// beside the first. The thread shows the branch that ends at the conversation's head; queued messages wait
// outside the tree.
package conversations

import (
	"sync"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// Service keeps the conversations. Chat has one, for what running replies show.
type Service struct {
	*assistant.Service
	files *files.Service
	// mu guards drafts and waiting.
	mu sync.Mutex
	// drafts holds the reply each running turn has streamed so far, by conversation, for threads
	// opened mid-reply.
	drafts map[string]*wire.Draft
	// waiting is what each running reply waits for before its first token, by conversation.
	waiting map[string]string
}

func New(a *assistant.Service, f *files.Service) *Service {
	return &Service{Service: a, files: f, drafts: map[string]*wire.Draft{}, waiting: map[string]string{}}
}
