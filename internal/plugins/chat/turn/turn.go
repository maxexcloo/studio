package turn

import (
	"cmp"
	"context"
	"errors"
	"io"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/conversing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// begin starts a turn in the conversation, on model when it names one, which becomes the
// conversation's; a preset's ID sets the conversation up as the preset does. As it starts, change returns the message the thread continues from (nil for its
// head) and the messages to append; the turn answers the last user message. When the turn ends, done
// or stopped, the next queued message starts the following one; a failed turn leaves the queue waiting.
func (s *Service) begin(ctx context.Context, a accounts.Account, id, model string, loading func(string), change conversations.Change) (wire.Conversation, error) {
	c, err := s.conversations.Lookup(ctx, a.ID, id)
	if err != nil {
		return c, err
	}
	if c.Status == "running" {
		return c, conversations.ErrRunning
	}
	chosen, err := s.Texts().Model(ctx, a, cmp.Or(model, c.Model))
	if err != nil {
		return c, err
	}
	ready, err := s.start(c.ID)
	if err != nil {
		return c, err
	}
	c, after, records, err := s.conversations.StartTurn(ctx, a, c, chosen, change)
	if err != nil {
		ready(nil)
		return c, err
	}
	// A turn starting waits for nothing yet.
	conversations.ConversationChanged.Publish(s.Publish, a.ID, c)
	if after != nil {
		conversations.MessagesRemoved.Publish(s.Publish, a.ID, wire.RemovedAfter{After: *after, ConversationID: c.ID})
	}
	for _, m := range records {
		conversations.MessageSaved.Publish(s.Publish, a.ID, wire.ThreadMessage{ConversationID: c.ID, Message: m})
	}
	work, cancel := context.WithCancelCause(radiance.WithTrace(radiance.WithLoading(s.Context, loading)))
	ready(cancel)
	go func() {
		defer s.wg.Done()
		if !modelnames.IsCloud(c.Model) {
			slog.Info("Chat reply goes to Radiance", "conversation", c.ID, "model", c.Model, "trace", radiance.Trace(work))
		}
		last, err := s.reply(work, a, c, chosen.Model)
		s.mu.Lock()
		delete(s.running, c.ID)
		s.mu.Unlock()
		s.finish(work, a, c, last, err)
		s.learn(a.ID, c)
		if err == nil || errors.Is(context.Cause(work), answering.ErrStopped) {
			s.next(a.ID, c.ID, loading)
			// Titling follows, so the next queued message needn't wait for it.
			if last != nil {
				s.title(s.Context, a, c, last.Content)
				s.offerNext(s.Context, a, c, last.Content)
			} else if err == nil {
				// A reply that asked a question offers its own choices.
				s.title(s.Context, a, c, "")
			}
		}
		cancel(nil)
	}()
	return c, nil
}

// reply answers the conversation's last user message with its model or, where that fails or refuses,
// with its fallback, which carries on from what the thread has saved under the same settings, as the reply left them. A
// refusal stands where the fallback fails.
func (s *Service) reply(ctx context.Context, a accounts.Account, c wire.Conversation, chosen radiance.Model) (*wire.Message, error) {
	backup, usable := choosing.Choice{}, false
	if c.FallbackModel != "" && c.FallbackModel != c.Model {
		var err error
		if backup, err = s.Texts().Model(ctx, a, c.FallbackModel); err == nil {
			usable = true
		} else if !errors.Is(err, choosing.ErrModel) {
			slog.Warn("Chat could not look up a fallback model", "conversation", c.ID, "model", c.FallbackModel, "error", err)
		}
	}
	if !usable {
		c.FallbackModel = ""
		return s.turn(ctx, a.ID, &c, chosen)
	}
	last, err := s.turn(ctx, a.ID, &c, chosen)
	refused := err == nil && last != nil && asking.Declined(last.Content, nil)
	if ctx.Err() != nil || !refused && !modelFailed(err) {
		return last, err
	}
	slog.Info("A chat's fallback model replies", "conversation", c.ID, "model", c.Model, "fallback", backup.ID, "refused", refused, "trace", radiance.Trace(ctx), "error", err)
	// What the first model streamed leaves the open thread.
	conversations.DraftDropped.Publish(s.Publish, a.ID, wire.DroppedDraft{ConversationID: c.ID})
	c.Model, c.FallbackModel = backup.ID, ""
	other, otherErr := s.turn(asking.Because(ctx, backup.ID, statistics.ReasonFallback), a.ID, &c, backup.Model)
	if refused && otherErr != nil && ctx.Err() == nil {
		conversations.DraftDropped.Publish(s.Publish, a.ID, wire.DroppedDraft{ConversationID: c.ID})
		return last, nil
	}
	return other, otherErr
}

// modelFailed reports whether a turn ended because its model could not answer or refused, rather than
// by Studio's own rules or records.
func modelFailed(err error) bool {
	if err == nil || errors.Is(err, safety.ErrRefused) {
		return false
	}
	if _, ok := errors.AsType[*radiance.HTTPError](err); ok {
		return true
	}
	if _, ok := errors.AsType[*radiance.StreamError](err); ok {
		return true
	}
	if _, ok := errors.AsType[*remote.Error](err); ok {
		return true
	}
	if _, ok := errors.AsType[fleet.HeldError](err); ok {
		return true
	}
	return errors.Is(err, radiance.ErrRefused) || errors.Is(err, radiance.ErrEnded) || errors.Is(err, asking.ErrUnusable) || errors.Is(err, errBlank) ||
		errors.Is(err, choosing.ErrModel) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, context.DeadlineExceeded) || radiance.Lost(err)
}

// maxRounds bounds the model-and-tool rounds in one reply.
const maxRounds = 24

// turnState is a turn under way: what its rounds send the model, and what has happened in it so far.
type turnState struct {
	s       *Service
	account int64
	c       wire.Conversation
	model   radiance.Model
	// records are the thread's messages and what the turn adds to them, and asked the person's latest.
	records []wire.Message
	asked   string
	briefing.Brief
	// summary is the gist of the messages left out, and summarised whether this turn wrote it.
	summary    wire.Summary
	summarised bool
	// said is the person's messages as they wrote them.
	said conversing.Said
	// contextFrom is the oldest message sent, and cut how the last round cut the thread, once counted.
	contextFrom int64
	cut         conversing.Cut
	counted     bool
	// left is the percent of the context the whole thread leaves free, -1 where it isn't known, and
	// marked what the conversation says.
	left, marked int
	// limit is the model's context, 0 where it isn't known. A cloud model's comes from its gateway's
	// list and its size is a guess, so a refusal as too long refits on less, twice at most.
	limit    int
	refitted int
	// opening is what a local reply shows until Radiance says why it holds it. The model stays open once
	// it has replied in the turn, unless it makes way for another.
	opening                          string
	called, nudged, blank, continued bool
	// streamed is whether the reply under way has shown any text or reasoning.
	streamed bool
	// found are the tools find_tools found. They are offered after the rest in the order they were
	// found, so each one leaves the tools before it as they were.
	found []string
	// early queues a reply's first generate call as its prompts are written, and ends however the turn
	// does.
	early *runner.Batch
}

// turn answers the conversation's last user message, and leaves in c the settings the reply changed. Stopped or
// failing, it returns the text written so far.
func (s *Service) turn(ctx context.Context, account int64, c *wire.Conversation, model radiance.Model) (*wire.Message, error) {
	t := &turnState{s: s, account: account, c: *c, model: model, contextFrom: c.ContextFrom, limit: s.limits.of(model), left: -1, marked: -1}
	if c.RoomLeft != nil {
		t.marked = *c.RoomLeft
	}
	defer func() {
		*c = t.c
		if t.early != nil {
			t.early.End()
		}
	}()
	ctx, err := t.assemble(ctx)
	if err != nil {
		return nil, err
	}
	for round := range maxRounds {
		if err := t.join(ctx); err != nil {
			return nil, err
		}
		a, err := s.Store.Accounts.EnabledAccount(ctx, account)
		if err != nil {
			return nil, err
		}
		if err = s.mayUse(ctx, a, c.Model); err != nil {
			return nil, err
		}
		// The last round offers no tools, so a long chain still ends in a reply.
		step := t.offer(a, round < maxRounds-1)
		held := time.Now()
		history, err := t.fitted(ctx, step, round, held)
		if err != nil {
			return nil, err
		}
		out, err := t.write(ctx, step, history, held)
		if err != nil {
			return nil, err
		}
		err = out.err
		// A reply cut short once prompts of it queued never starts over: it carries on from the
		// thread, which says what is queued.
		if out.interrupted || len(out.kept) > 0 {
			t.called = t.called || len(out.kept) > 0
			if text := radiance.WithoutThinking(out.text); len(out.kept) == 0 && text != "" {
				if err := s.conversations.Save(ctx, t.account, t.c, &t.records, wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: text}, Stats: out.stats}); err != nil {
					return nil, err
				}
			}
			t.records = append(t.records, out.kept...)
			if out.interrupted {
				continue
			}
			retryAfter, transient := answering.Transient(ctx, err)
			if !transient || t.continued {
				return nil, err
			}
			t.continued = true
			slog.Warn("Chat stream dropped after prompts queued; continuing once", "conversation", t.c.ID, "model", t.c.Model, "queued", t.early.Queued(), "error", err)
			s.conversations.Wait(t.account, t.c.ID, s.answering.RetryLine(ctx, t.c, err))
			waitErr := answering.Sleep(ctx, answering.RetryDelay(0, retryAfter))
			s.conversations.Wait(t.account, t.c.ID, "")
			if waitErr != nil {
				return nil, waitErr
			}
			continue
		}
		// A stopped or broken reply keeps the text written so far; a transient mid-stream drop
		// saves what arrived and continues once automatically instead of stopping mid-sentence.
		if err != nil && out.text != "" {
			if !t.continued && round+1 < maxRounds {
				if retryAfter, transient := answering.Transient(ctx, err); transient {
					t.continued = true
					partial := wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: out.text}, Stats: out.stats}
					if saveErr := s.conversations.Save(ctx, t.account, t.c, &t.records, partial); saveErr != nil {
						return nil, saveErr
					}
					t.records = append(t.records, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: conversing.ContinueNudge}})
					delay := answering.RetryDelay(0, retryAfter)
					slog.Warn("Chat stream dropped mid-reply; continuing once", "conversation", t.c.ID, "model", t.c.Model, "delay", delay, "trace", radiance.Trace(ctx), "error", err)
					s.conversations.Wait(t.account, t.c.ID, s.answering.RetryLine(ctx, t.c, err))
					if waitErr := answering.Sleep(ctx, delay); waitErr != nil {
						s.conversations.Wait(t.account, t.c.ID, "")
						return nil, waitErr
					}
					s.conversations.Wait(t.account, t.c.ID, "")
					continue
				}
			}
			return &wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: out.text}, Stats: out.stats}, err
		}
		if refused, ok := errors.AsType[*radiance.HTTPError](err); err != nil && ok && conversing.OverLong(refused) {
			// A turn with nothing left to cut says nothing of how long a chat may be.
			if cuts := conversing.Cuts(step.thread); t.refitted < 2 && len(cuts) > 1 && t.cut != cuts[len(cuts)-1] {
				if limit := s.limits.refused(model, t.limit, refused.Message, history, step.Offered); limit > 0 {
					t.refitted, t.limit, t.counted = t.refitted+1, limit, false
					continue
				}
			}
		}
		if err != nil {
			return nil, err
		}
		// The model has seen the images the tools returned, so later rounds leave them out.
		for i := range t.records {
			if t.records[i].ID == 0 && t.records[i].Content == conversing.Reviewed {
				t.records[i].Images, t.records[i].Content = nil, conversing.ReviewedEarlier
			}
		}
		if len(out.reply.Calls) == 0 && strings.TrimSpace(out.reply.Content) == "" {
			// An empty reply never ends a turn as finished: it is asked for once more, then the turn
			// ends with the reason, as it does at the round limit.
			if t.blank {
				return nil, errBlank
			}
			t.blank = true
			t.records = append(t.records, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: conversing.BlankNudge}})
			continue
		}
		if len(out.reply.Calls) == 0 {
			// A reply that says it made something in a turn that called no tool gets one more round to
			// make it, while that round still offers the generation tool.
			if _, generates := step.Usable["generate"]; generates && !t.called && !t.nudged && round+1 < maxRounds-1 && conversing.ClaimsResults(out.reply.Content) {
				t.nudged = true
				t.records = append(t.records,
					wire.Message{ChatMessage: out.reply},
					wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: conversing.UnmadeNudge}})
				continue
			}
			return &wire.Message{ChatMessage: out.reply, Stats: out.stats}, nil
		}
		t.called = true
		level, addOns := t.c.Enhance, t.c.EnhanceAddOns
		seen, asking, err := t.runCalls(ctx, step, out)
		if err != nil {
			return nil, err
		}
		// A reply that changed the chat's Enhance writes the rest of its prompts so.
		if t.c.Enhance != level || !reflect.DeepEqual(t.c.EnhanceAddOns, addOns) {
			if ctx, err = t.compose(ctx); err != nil {
				return nil, err
			}
		}
		// A question waits for the person's answer, which comes as their next message.
		if asking {
			return nil, nil
		}
		if len(seen) > 0 {
			// Unsaved, it has no ID, so a later round never starts its context here.
			t.records = append(t.records, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: conversing.Reviewed, Images: seen}})
		}
	}
	return nil, errToolRounds
}

// Resume restarts the turns a shutdown cut, from their saved messages. One that can't restart fails with Retry.
// Studio answers requests by then, so a turn begun since it started is left to run.
func (s *Service) Resume(ctx context.Context) {
	cuts, err := s.conversations.CutTurns(ctx, func() []string {
		s.mu.Lock()
		defer s.mu.Unlock()
		return slices.Collect(maps.Keys(s.begun))
	})
	s.mu.Lock()
	s.begun = nil
	s.mu.Unlock()
	if err != nil {
		slog.Error("Find chat replies to resume", "error", err)
	}
	for _, c := range cuts {
		a, err := s.Store.Accounts.EnabledAccount(ctx, c.Account)
		if err == nil {
			_, err = s.begin(ctx, a, c.ID, "", nil, conversations.Saying())
		}
		if err == nil {
			continue
		}
		slog.Warn("Resume a chat reply", "conversation", c.ID, "error", err)
		s.conversations.FailCut(ctx, c)
	}
}
