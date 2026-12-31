package conversations

import (
	"context"

	"github.com/maxexcloo/studio/internal/events"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// Stream publishes streamed text or reasoning and keeps it for threads opened later.
func (s *Service) Stream(account int64, c wire.Conversation, kind events.Kind[wire.StreamedText], text string) {
	s.mu.Lock()
	d := s.drafts[c.ID]
	if d == nil || d.Turn != c.Turn {
		d = &wire.Draft{Turn: c.Turn}
		s.drafts[c.ID] = d
	}
	if kind == ReplyStreamed {
		d.Text += text
	} else {
		d.Thinking += text
	}
	s.mu.Unlock()
	kind.Publish(s.Publish, account, wire.StreamedText{ConversationID: c.ID, Turn: c.Turn, Text: text})
}

// draftOf is the reply a conversation has streamed so far, nil when none is under way.
func (s *Service) draftOf(id string) *wire.Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d := s.drafts[id]; d != nil {
		copied := *d
		return &copied
	}
	return nil
}

// DropDraft forgets what a conversation's reply has streamed, reporting whether it had any.
func (s *Service) DropDraft(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	had := s.drafts[id] != nil
	delete(s.drafts, id)
	return had
}

// WaitsFor is what a conversation's running reply waits for, or "".
func (s *Service) WaitsFor(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.waiting[id]
}

// Wait shows on the conversation what its reply waits for, or clears it.
func (s *Service) Wait(account int64, id, why string) {
	s.mu.Lock()
	if s.waiting[id] == why {
		s.mu.Unlock()
		return
	}
	if why == "" {
		delete(s.waiting, id)
	} else {
		s.waiting[id] = why
	}
	s.mu.Unlock()
	ctx := context.WithoutCancel(s.Context)
	c, err := s.Lookup(ctx, account, id)
	if err != nil {
		return
	}
	s.Changed(account, c)
}

// Changed publishes the conversation as it now stands, with what its reply waits for, and returns it.
func (s *Service) Changed(account int64, c wire.Conversation) wire.Conversation {
	c = s.offering(s.Context, account, c)
	s.mu.Lock()
	c.Waiting = s.waiting[c.ID]
	s.mu.Unlock()
	ConversationChanged.Publish(s.Publish, account, c)
	return c
}
