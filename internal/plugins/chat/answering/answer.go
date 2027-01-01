package answering

import (
	"context"
	"time"

	"github.com/maxexcloo/studio/internal/llm/conversing"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
)

// HoldPoll and HoldLimit are the queue's: how often a reply that hasn't started asks Radiance why,
// and how long it may wait before it fails with that reason.
var HoldPoll, HoldLimit = fleet.HoldPoll, fleet.HoldLimit

// reply is the conversation's reply, held as the queue holds a job.
func (s *Service) reply(account int64, c wire.Conversation) conversing.Reply {
	reason := fleet.HoldReason(s.Radiance, s.Store.Models, c.Model)
	return conversing.Reply{Texts: s.Texts(), Model: c.Model, Conversation: c.ID,
		Show:  func(why string) { s.shows.Wait(account, c.ID, why) },
		Shown: func() string { return s.shows.WaitsFor(c.ID) },
		Hold: conversing.Hold{
			Why:    func(ctx context.Context) string { why, _ := reason(ctx); return why },
			Follow: func(ctx context.Context, show func(string)) { fleet.FollowLoad(ctx, reason, show) },
			Poll:   HoldPoll, LoadPoll: fleet.LoadPoll, Limit: HoldLimit,
			Fail: func(why string) error { return fleet.HeldError{Why: why} },
			Card: fleet.WaitingForCard, Memory: fleet.WaitingForMemory,
		}}
}

// Answer has the conversation's model answer messages, showing on the conversation what it waits for until
// begins says it has begun (conversing.Reply.Answer).
func (s *Service) Answer(ctx context.Context, account int64, c wire.Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begins *conversing.Beginning) (radiance.ChatMessage, error) {
	return s.reply(account, c).Answer(ctx, opening, start, messages, tools, delta, begins)
}

// InputTokens counts a prompt's tokens on a Radiance model, showing on the conversation what that waits for
// (conversing.Reply.InputTokens).
func (s *Service) InputTokens(ctx context.Context, account int64, c wire.Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	return s.reply(account, c).InputTokens(ctx, opening, start, messages, tools)
}

// WaitForMemory waits out a refusal for memory, showing so on the conversation (conversing.Reply.WaitForMemory).
func (s *Service) WaitForMemory(ctx context.Context, account int64, c wire.Conversation, start time.Time, err error) error {
	return s.reply(account, c).WaitForMemory(ctx, start, err)
}
