// Package briefing is what a reply's model is told: its instructions, the taste, models, services and work it is
// given with them, and how much of the thread fits beside them.
package briefing

import "github.com/maxexcloo/studio/internal/assistant"

// Service composes what a reply's model is told.
type Service struct{ *assistant.Service }

func New(a *assistant.Service) *Service { return &Service{a} }
