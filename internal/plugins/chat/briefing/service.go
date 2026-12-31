// Package briefing gathers what a reply's model is told besides the thread: the person's instructions and taste, the
// models, the services and the work the chat queued. internal/llm/conversing words it.
package briefing

import "github.com/maxexcloo/studio/internal/assistant"

// Service composes what a reply's model is told.
type Service struct{ *assistant.Service }

func New(a *assistant.Service) *Service { return &Service{a} }
