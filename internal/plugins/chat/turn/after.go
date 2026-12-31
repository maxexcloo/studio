package turn

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/llm/conversing"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// title names a conversation after its first reply with the assistant model, unless someone named it.
func (s *Service) title(ctx context.Context, a accounts.Account, c wire.Conversation, reply string) {
	first, err := s.conversations.FirstAsked(ctx, a.ID, c.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	if err != nil {
		slog.Warn("Read a chat to title it", "conversation", c.ID, "error", err)
		return
	}
	if safety.Refused(first) {
		return
	}
	line, err := s.writer.Title(ctx, a, c, first, reply, s.holds(a, c))
	if err != nil {
		slog.Warn("Title a chat", "conversation", c.ID, "error", err)
		return
	}
	titled, err := s.conversations.SetTitle(ctx, a.ID, c.ID, line)
	if err == nil {
		s.conversations.Changed(a.ID, titled)
	} else if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Save a chat's title", "conversation", c.ID, "error", err)
	}
}

// offerNext offers the person short next messages under a chat's newest reply, unless a later turn,
// such as a queued message's, has begun. A failure leaves none.
func (s *Service) offerNext(ctx context.Context, a accounts.Account, c wire.Conversation, reply string) {
	if now, err := s.conversations.Lookup(ctx, a.ID, c.ID); err != nil || now.Turn != c.Turn || now.Status == "running" {
		return
	}
	records, err := s.conversations.Records(ctx, a.ID, c.ID, 0, true)
	if err != nil {
		slog.Warn("Read a chat to suggest next messages", "conversation", c.ID, "error", err)
		return
	}
	var request string
	var tools []string
	for _, m := range slices.Backward(records) {
		if m.Role == "user" && m.Content != "" {
			request = m.Content
			break
		}
		for _, call := range m.Calls {
			tools = append(tools, call.Function.Name)
		}
	}
	if safety.Refused(request) {
		return
	}
	origin, err := s.origin.Direction(ctx, a.ID, c.ID, 0, 0)
	if err != nil {
		slog.Warn("Read a chat's direction to suggest next messages", "conversation", c.ID, "error", err)
	}
	made, err := s.origin.Made(ctx, a.ID, c.ID)
	if err != nil {
		slog.Warn("Read what a chat made to suggest next messages", "conversation", c.ID, "error", err)
	}
	next, err := s.writer.Next(ctx, a, c, request, reply, tools, origin, made, s.holds(a, c))
	if err != nil {
		slog.Warn("Suggest next chat messages", "conversation", c.ID, "error", err)
		return
	}
	updated, err := s.conversations.SetNext(ctx, a.ID, c, next)
	if err == nil {
		s.conversations.Changed(a.ID, updated)
	} else if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Save next chat messages", "conversation", c.ID, "error", err)
	}
}

// holds shows on the conversation what writing after its turn waits for, leaving alone what a turn that has
// begun since shows.
func (s *Service) holds(a accounts.Account, c wire.Conversation) choosing.Hold {
	return choosing.Hold{
		Wait: func(ctx context.Context, start time.Time, refused error) error {
			return s.answering.WaitForMemory(ctx, a.ID, c, start, refused)
		},
		Done: func() {
			s.mu.Lock()
			_, active := s.running[c.ID]
			s.mu.Unlock()
			if !active {
				s.conversations.Wait(a.ID, c.ID, "")
			}
		},
	}
}

// Summarise writes the gist of a whole conversation, for a new one to carry on from. The conversation
// stays as it is.
func (s *Service) Summarise(ctx context.Context, a accounts.Account, in wire.ConversationPath) (wire.WholeSummary, error) {
	c, err := s.conversations.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return wire.WholeSummary{}, err
	}
	if c.Status == "running" {
		return wire.WholeSummary{}, conversations.ErrRunning
	}
	records, err := s.conversations.Records(ctx, a.ID, c.ID, 0, true)
	if err != nil {
		return wire.WholeSummary{}, err
	}
	if len(records) == 0 {
		return wire.WholeSummary{}, conversations.ErrNoMessage
	}
	// What Studio refused stays out, the last message too.
	if _, err = withhold(records); err != nil && !errors.Is(err, safety.ErrRefused) {
		return wire.WholeSummary{}, err
	}
	sofar, err := s.conversations.Summary(ctx, a.ID, c.ID, records)
	if err != nil {
		return wire.WholeSummary{}, err
	}
	whole, err := s.writer.Whole(ctx, a.ID, c, lines(records), sofar)
	return wire.WholeSummary{Summary: whole}, err
}

// summarise folds the messages a turn leaves out of its model's context into the rolling summary and saves
// it. A failure keeps the summary as it was.
func (s *Service) summarise(ctx context.Context, account int64, c wire.Conversation, thread []conversing.Message, start int, sofar wire.Summary) wire.Summary {
	sum, err := s.writer.Summary(ctx, account, c, thread, start, sofar)
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("Summarise a chat's earlier messages", "conversation", c.ID, "error", err)
		}
		return sofar
	}
	if err := s.conversations.SetSummary(ctx, account, c.ID, sum); err != nil {
		slog.Warn("Save a chat's summary", "conversation", c.ID, "error", err)
	}
	return sum
}
