// Package presets keeps the presets a chat can start from, a person's own and those offered to everyone, and
// is the tool that changes them.
package presets

import "github.com/maxexcloo/studio/internal/assistant"

// Service keeps the presets.
type Service struct{ *assistant.Service }

func New(a *assistant.Service) *Service { return &Service{a} }
