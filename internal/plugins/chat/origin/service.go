// Package origin is what Chat tells the rest of Studio of its conversations, which is domains.Chats, and what a
// chat asked for and made, for whoever writes from it.
package origin

import (
	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
)

// Service reads the conversations for others.
type Service struct {
	*assistant.Service
	conversations *conversations.Service
	files         *files.Service
}

func New(a *assistant.Service, c *conversations.Service, f *files.Service) *Service {
	return &Service{a, c, f}
}
