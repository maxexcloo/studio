package turn

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Start answers a new message, on another model when the form names one, such as when the
// conversation's model is gone. While a reply runs, the message waits for it to end or, with steer,
// for its next step.
func (s *Service) Start(ctx context.Context, a accounts.Account, in wire.NewMessage) (wire.Conversation, error) {
	user, err := s.userMessage(ctx, a.ID, in.Content, in.Images, in.Files)
	if err != nil {
		return wire.Conversation{}, err
	}
	user.TimeZone = in.TimeZone
	s.Queue.Attend()
	// A sent message is no longer the conversation's unsent one.
	sent := func(c wire.Conversation) (wire.Conversation, error) {
		if err := s.conversations.ClearSent(ctx, a.ID, c.ID, in.Content); err != nil {
			slog.Warn("Clear a chat's unsent message", "conversation", c.ID, "error", err)
		}
		return c, nil
	}
	// Each try either starts a turn or queues behind a running one; a turn ending in between retries.
	for range 3 {
		var c wire.Conversation
		c, err = s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), conversations.Saying(user))
		if !errors.Is(err, conversations.ErrRunning) {
			if err != nil {
				return c, err
			}
			return sent(c)
		}
		queued := user
		queued.Queue = "next"
		if in.Steer {
			queued.Queue = "steer"
		}
		c, queued, err = s.conversations.QueueMessage(ctx, a.ID, in.ID, queued)
		if errors.Is(err, conversations.ErrIdle) {
			continue
		}
		if err != nil {
			return c, err
		}
		conversations.MessageSaved.Publish(s.Publish, a.ID, wire.ThreadMessage{ConversationID: c.ID, Message: queued})
		if in.Steer {
			s.runner.Steer(c.ID)
		}
		return sent(c)
	}
	return wire.Conversation{}, err
}

// Steer sends a queued message into the running turn at its next step, or starts a turn with it
// when none is running.
func (s *Service) Steer(ctx context.Context, a accounts.Account, in wire.MessagePath) (wire.Conversation, error) {
	c, err := s.conversations.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	for range 3 {
		var m wire.Message
		m, err = s.conversations.SteerQueued(ctx, c.ID, in.MessageID)
		if err == nil {
			conversations.MessageSaved.Publish(s.Publish, a.ID, wire.ThreadMessage{ConversationID: c.ID, Message: m})
			s.runner.Steer(c.ID)
			return c, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			break
		}
		c, err = s.send(ctx, a, c.ID, in.MessageID, radiance.Loading(ctx))
		if !errors.Is(err, conversations.ErrRunning) {
			break
		}
	}
	return c, err
}

// send starts a turn with a queued message, moving it to the end of the conversation.
func (s *Service) send(ctx context.Context, a accounts.Account, conversation string, id int64, loading func(string)) (wire.Conversation, error) {
	c, err := s.begin(ctx, a, conversation, "", loading, conversations.Sending(id))
	if err == nil {
		conversations.MessagesDeleted.Publish(s.Publish, a.ID, wire.DeletedMessages{ConversationID: c.ID, IDs: []int64{id}})
	}
	return c, err
}

// next starts a turn with the conversation's next queued message, steering ones first, if any.
func (s *Service) next(account int64, conversation string, loading func(string)) {
	ctx := s.Context
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return
	}
	id, err := s.conversations.NextQueued(ctx, conversation)
	if err == nil {
		_, err = s.send(ctx, a, conversation, id, loading)
	}
	// A turn someone started meanwhile takes the queue up when it ends.
	if err != nil && !errors.Is(err, sql.ErrNoRows) && !errors.Is(err, conversations.ErrRunning) && !errors.Is(err, assistant.ErrStopping) {
		slog.Warn("Start a queued chat message", "conversation", conversation, "error", err)
	}
}

// Resend answers an edited user message as a new version beside it, which the thread then follows,
// on another model when the form names one.
func (s *Service) Resend(ctx context.Context, a accounts.Account, in wire.EditedMessage) (wire.Conversation, error) {
	user, err := s.userMessage(ctx, a.ID, in.Content, in.Images, in.Files)
	if err != nil {
		return wire.Conversation{}, err
	}
	user.TimeZone = in.TimeZone
	return s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), conversations.Resending(in.MessageID, user))
}

// Regenerate answers a user message (or a reply's user message) again as a new version, the last
// unless the form names one, on another model when the form names one. With continue, a failed
// reply resumes from its saved messages rather than starting from scratch.
func (s *Service) Regenerate(ctx context.Context, a accounts.Account, in wire.RegenerateRequest) (wire.Conversation, error) {
	if in.Continue {
		c, err := s.conversations.Lookup(ctx, a.ID, in.ID)
		if err != nil {
			return c, err
		}
		if c.Status != "failed" {
			return c, assistant.ErrInput
		}
		return s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), conversations.Saying())
	}
	return s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), conversations.Regenerating(in.MessageID))
}

func (s *Service) Stop(ctx context.Context, a accounts.Account, in wire.ConversationPath) (plugin.None, error) {
	c, err := s.conversations.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return plugin.None{}, err
	}
	s.mu.Lock()
	cancel, ok := s.running[c.ID]
	for !ok && s.starting[c.ID] > 0 {
		s.started.Wait()
		cancel, ok = s.running[c.ID]
	}
	s.mu.Unlock()
	if !ok {
		return plugin.None{}, conversations.ErrIdle
	}
	cancel(answering.ErrStopped)
	return plugin.None{}, nil
}

var ErrImages = errors.New("Choose up to 8 of your own images")

// userMessage is a user message with its content and images, which must be the account's own.
func (s *Service) userMessage(ctx context.Context, account int64, content string, images, files []int64) (wire.Message, error) {
	content = strings.TrimSpace(content)
	// Up to 64 KB of text.
	if content == "" && len(images) == 0 && len(files) == 0 || len(content) > 64<<10 {
		return wire.Message{}, assistant.ErrInput
	}
	if len(images) > 8 {
		return wire.Message{}, ErrImages
	}
	if len(images) > 0 {
		for i, id := range images {
			if slices.Contains(images[:i], id) {
				return wire.Message{}, ErrImages
			}
		}
		found, err := s.Store.Items.MediaByID(ctx, account, images)
		if err != nil {
			return wire.Message{}, err
		}
		for _, id := range images {
			item, ok := found[id]
			if !ok || item.Kind != "image" {
				return wire.Message{}, ErrImages
			}
		}
	}
	attached, err := s.files.Attached(ctx, account, files)
	if err != nil {
		return wire.Message{}, err
	}
	return wire.Message{Role: "user", Content: content, Images: images, Files: attached}, nil
}
