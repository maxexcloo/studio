package chat

import (
	"log/slog"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// learn teaches Taste from what the person asked in a turn, once the chat makes pictures or video.
func (s *service) learn(account int64, c wire.Conversation) {
	if !s.On("taste") {
		return
	}
	asked, err := s.conversations.AskedIn(s.Context, account, c)
	if err != nil {
		slog.Warn("Read a chat's requests for Taste", "conversation", c.ID, "error", err)
	}
	for _, r := range asked {
		s.Heard(s.Context, account, r.Source, r.Text)
	}
}
