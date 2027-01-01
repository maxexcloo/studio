package turn

import (
	"cmp"
	"context"
	"crypto/rand"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// conversationID matches an ID as rand.Text makes them.
var conversationID = regexp.MustCompile(`^[A-Z2-7]{26}$`)

func (s *Service) Create(ctx context.Context, a accounts.Account, in wire.NewConversation) (wire.Conversation, error) {
	c := wire.Conversation{ID: cmp.Or(in.ID, rand.Text()), Title: "New Conversation", Status: "idle", UpdatedAt: time.Now().UnixMilli()}
	if !conversationID.MatchString(c.ID) || !in.Valid() {
		return c, assistant.ErrInput
	}
	if in.Instructions != nil {
		c.Instructions = *in.Instructions
	} else {
		prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
		if err != nil {
			return c, err
		}
		c.Instructions = strings.TrimSpace(*cmp.Or(prefs.ChatInstructions, new(string)))
	}
	if strings.TrimSpace(in.Title) != "" {
		c.Title = strings.TrimSpace(in.Title)
	}
	if utf8.RuneCountInString(c.Title) > wire.MaxTitle {
		return c, assistant.ErrInput
	}
	var opening wire.Message
	var err error
	if in.Message != nil {
		if opening, err = s.userMessage(ctx, a.ID, in.Message.Content, in.Message.Images, in.Message.Files); err != nil {
			return c, err
		}
		opening.TimeZone = in.Message.TimeZone
	}
	// A conversation nobody chose a model for answers on the text default.
	if c.Model, err = s.Texts().TextModel(ctx, a, in.Model); err != nil {
		return c, err
	}
	model, err := s.Texts().Model(ctx, a, c.Model)
	if err != nil {
		return c, err
	}
	c.Model = model.ID
	if c, err = s.conversations.Create(ctx, a.ID, c, in.ConversationSettings, model.Preset); err != nil {
		return c, err
	}
	if in.Message == nil {
		return s.conversations.Changed(a.ID, c), nil
	}
	s.Queue.Attend()
	begun, err := s.begin(ctx, a, c.ID, "", radiance.Loading(ctx), conversations.Saying(opening))
	if err != nil {
		// No event has told of it yet, so it goes as if never made.
		s.conversations.Discard(context.WithoutCancel(ctx), a.ID, c.ID)
	}
	return begun, err
}
