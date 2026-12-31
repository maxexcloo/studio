package turn

import (
	"cmp"
	"context"
	"log/slog"
	"strings"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/llm/conversing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/radiance"
)

// roundReply is a round's reply as far as it came, with err what ended it early.
type roundReply struct {
	reply radiance.ChatMessage
	stats *wire.Stats
	text  string
	// kept is what the thread holds of an early batch once the reply is cut short, and interrupted
	// whether the person did that.
	kept        []wire.Message
	interrupted bool
	err         error
}

// write has the model write a round's reply, trying again after a passing failure while nothing of it
// has shown. Its error is one that ends the turn whatever was written.
func (t *turnState) write(ctx context.Context, step turnStep, history []radiance.ChatMessage, held time.Time) (out roundReply, err error) {
	s := t.s
	var written strings.Builder
	for attempt := 0; ; attempt++ {
		// What the last attempt streamed leaves the open thread as this one starts.
		if t.streamed {
			conversations.DraftDropped.Publish(s.Publish, t.account, wire.DroppedDraft{ConversationID: t.c.ID})
		}
		// Text after a call that is already in the thread comes with the rest of the reply.
		saved := &atomic.Bool{}
		stream := func(kind events.Kind[wire.StreamedText]) func(string) {
			return func(text string) {
				if !saved.Load() {
					s.conversations.Stream(t.account, t.c, kind, text)
				}
			}
		}
		deltas, thinking := answering.BatchDeltas(stream(conversations.ReplyStreamed)), answering.BatchDeltas(stream(conversations.ThinkingStreamed))
		written.Reset()
		begins := &conversing.Beginning{}
		begin := func() { begins.Begin(func() { s.conversations.Wait(t.account, t.c.ID, "") }) }
		started, first, firstAnswer, reasoned, pieces := time.Now(), time.Time{}, time.Time{}, false, 0
		piece := func() {
			if first.IsZero() {
				first = time.Now()
			}
			begin()
			pieces++
		}
		// The reply runs as long as its model allows, reasoning included; tools keep their own caps.
		replying, stopReply := context.WithCancelCause(asking.WithSampling(ctx, t.c.Temperature, t.c.TopP))
		if effort := conversing.Effort(t.c.Model, t.c.Thinking); effort != "" && t.model.Capabilities.Reasoning {
			replying = asking.WithReasoningEffort(replying, effort)
		}
		// Prompts take most of a step to write, so the thread shows them coming.
		t.early = nil
		firstCall, last, resent := "", "", false
		replying = radiance.WithCalling(replying, func(call radiance.ChatCall) {
			begin()
			if firstCall == "" {
				firstCall = call.ID
			}
			// What was on its way as the reply ended still arrives.
			if call.Function.Name != "generate" || resent {
				return
			}
			args := call.Function.Arguments
			// A call only ever grows, so one that reads otherwise is its reply sent again.
			if t.early != nil && call.ID == firstCall && !strings.HasPrefix(args, last) {
				resent = true
				stopReply(runner.ErrResent)
				return
			}
			// Only a quote can finish a prompt.
			more := strings.Contains(args[min(len(last), len(args)):], `"`)
			if last = args; !more && args != "" {
				return
			}
			given := runner.ReadCall(args)
			line := writer.WritingPrompts(len(given.Prompts), given.Expected())
			if t.early != nil {
				line = t.early.Shows(line)
			}
			s.conversations.Wait(t.account, t.c.ID, line)
			// The calls before it could change what a later one makes, so only the first queues early.
			if call.ID == "" || call.ID != firstCall {
				return
			}
			if t.early == nil {
				if tool, ok := step.Usable["generate"]; ok {
					t.early = s.runner.Early(ctx, step.a, t.c, call, given, tool, t.records, t.asked, written.String(), saved, stopReply)
				}
			}
			if t.early != nil {
				t.early.Take(given.Prompts)
			}
		})
		replying = asking.WithoutCap(radiance.WithThinking(replying, func(text string) {
			reasoned = true
			piece()
			thinking.Add(text)
		}))
		write := func(text string) {
			piece()
			if reasoned && firstAnswer.IsZero() {
				firstAnswer = time.Now()
			}
			written.WriteString(text)
			deltas.Add(text)
		}
		out.reply, out.err = s.answering.Answer(replying, t.account, t.c, t.opening, held, history, step.Offered, write, begins)
		if !modelnames.IsCloud(t.c.Model) {
			if out.err == nil {
				t.opening = ""
			} else if radiance.MadeWay(out.err) {
				t.opening = answering.PausedLine
			}
		}
		stopReply(nil)
		thinking.Close()
		deltas.Close()
		// Dropped before the reply is saved, so a thread never reads it beside its saved message.
		t.streamed = s.conversations.DropDraft(t.c.ID)
		out.stats = &wire.Stats{Model: t.c.Model, OutputTokens: cmp.Or(out.reply.OutputTokens, pieces), DurationMS: time.Since(started).Milliseconds()}
		if !first.IsZero() {
			out.stats.FirstTokenMS = first.Sub(started).Milliseconds()
		}
		if !firstAnswer.IsZero() {
			out.stats.FirstAnswerMS = firstAnswer.Sub(started).Milliseconds()
		}
		if t.early != nil {
			cut := out.err
			if out.err == nil && !t.early.Continues(out.reply) {
				cut = runner.ErrResent
			}
			if cut != nil {
				var saveErr error
				if out.kept, saveErr = t.early.Abandon(out.stats); saveErr != nil {
					return out, saveErr
				}
				if out.interrupted = t.early.Steered() && ctx.Err() == nil; out.interrupted || len(out.kept) > 0 {
					out.err = cut
					break
				}
				// Nothing had queued, so a reply that is whole queues as any other.
				t.early = nil
			}
		}
		// A chat with a fallback turns to it rather than wait out an outage.
		if out.err == nil || written.Len() > 0 || t.continued || attempt >= len(answering.RetryDelays) || t.c.FallbackModel != "" && !radiance.MadeWay(out.err) {
			break
		}
		retryAfter, transient := answering.Transient(ctx, out.err)
		if !transient {
			break
		}
		// What it was reasoning is lost, so writing it again is its one more try.
		t.continued = begins.HasBegun() && radiance.MadeWay(out.err)
		delay := answering.RetryDelay(attempt, retryAfter)
		slog.Warn("Chat reply failed transiently; retrying", "conversation", t.c.ID, "model", t.c.Model, "attempt", attempt+1, "delay", delay, "trace", radiance.Trace(ctx), "error", out.err)
		s.conversations.Wait(t.account, t.c.ID, s.answering.RetryLine(ctx, t.c, out.err))
		if waitErr := answering.Sleep(ctx, delay); waitErr != nil {
			s.conversations.Wait(t.account, t.c.ID, "")
			return out, waitErr
		}
		held = time.Now()
	}
	out.text = written.String()
	return out, nil
}
