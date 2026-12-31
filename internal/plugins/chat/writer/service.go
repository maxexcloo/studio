// Package writer is all that Chat's text models write but a reply: prompts that repeat or refer back
// written again, a run's name and a chat's title (internal/llm/naming), its next messages and the summary of its
// earlier part. It gathers what they are told and, for those not yet in internal/llm, holds their instructions;
// storing what comes of it is others'.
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
