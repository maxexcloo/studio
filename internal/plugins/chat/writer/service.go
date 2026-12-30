// Package writer is all that Chat's text models write but a reply: the prompts of open scenes, prompts that
// repeat or refer back written again, a run's name, a chat's title, its next messages and the summary of its
// earlier part. It holds their instructions, picks their model and calls it; storing what comes of it is others'.
package writer

import "github.com/maxexcloo/studio/internal/assistant"

// Service writes for a chat.
type Service struct {
	*assistant.Service
	shows Shows
}

// Shows puts what a chat waits for on its conversation, or clears it.
type Shows interface {
	Wait(account int64, conversation, why string)
}

func New(a *assistant.Service, shows Shows) *Service { return &Service{a, shows} }
