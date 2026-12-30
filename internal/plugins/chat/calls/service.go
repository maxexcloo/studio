// Package calls is the tools a chat's model may call: which it is offered, those that belong to the chat itself
// and what is checked and tidied in a call before it runs. What runs them is another part's.
package calls

import (
	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
)

// Service offers a chat's tools and answers its own.
type Service struct {
	*assistant.Service
	conversations *conversations.Service
}

func New(a *assistant.Service, c *conversations.Service) *Service { return &Service{a, c} }
