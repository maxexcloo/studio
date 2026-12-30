package chat

import (
	"cmp"
	"context"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// claimsResults reports whether a reply says it made or queued media, as "Here are 20 new ones".
// "Here are" alone opens plenty of plain answers, so it counts only before media.
var claimsResults = regexp.MustCompile(`(?i)\b(here(?:['’]s| are| is) (?:\d+|your|the|some)(?: [\w-]+)? (?:images?|pictures?|photos?|videos?|clips?|songs?|tracks?|ones|versions|variations)|i(?:['’]ve| have) (?:made|queued|generated|created)|(?:queued|generating|generated) (?:\d+|them|your|the))\b`).MatchString

// unmadeNudge asks a model that claimed results without a tool call to make them.
const unmadeNudge = "Your reply said you made or queued media, but no tool ran in it. Call the generation tool now to make what you described."

// blankNudge asks once more for a reply that held neither text nor tool calls.
const blankNudge = "Your last reply was empty. Reply to the person in text."

// continueNudge asks a resumed reply whose last message was cut off to finish from where it stopped.
const continueNudge = "Your last reply was cut off. Continue from where it stopped without repeating what you already wrote."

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
		deltas, thinking := batchDeltas(stream(conversations.ReplyStreamed)), batchDeltas(stream(conversations.ThinkingStreamed))
		written.Reset()
		begins := &beginning{}
		begin := func() { begins.begin(func() { s.conversations.Wait(t.account, t.c.ID, "") }) }
		started, first, firstAnswer, reasoned, pieces := time.Now(), time.Time{}, time.Time{}, false, 0
		piece := func() {
			if first.IsZero() {
				first = time.Now()
			}
			begin()
			pieces++
		}
		// The reply runs as long as its model allows, reasoning included; tools keep their own caps.
		replying, stopReply := context.WithCancelCause(radiance.WithSampling(ctx, t.c.Temperature, t.c.TopP))
		if effort := thinkingEffort(t.c); effort != "" && t.model.Capabilities.Reasoning {
			replying = radiance.WithReasoningEffort(replying, effort)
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
				stopReply(errResent)
				return
			}
			// Only a quote can finish a prompt.
			more := strings.Contains(args[min(len(last), len(args)):], `"`)
			if last = args; !more && args != "" {
				return
			}
			given := readCall(args)
			s.conversations.Wait(t.account, t.c.ID, writingPrompts(len(given.prompts), given.expected()))
			// The calls before it could change what a later one makes, so only the first queues early.
			if call.ID == "" || call.ID != firstCall {
				return
			}
			if t.early == nil {
				if tool, ok := step.usable["generate"]; ok {
					t.early = s.streamedBatch(ctx, step.a, t.c, call, given, tool, t.records, t.asked, written.String(), saved, stopReply)
				}
			}
			if t.early != nil {
				t.early.take(given.prompts)
			}
		})
		replying = radiance.WithoutCap(radiance.WithThinking(replying, func(text string) {
			reasoned = true
			piece()
			thinking.add(text)
		}))
		write := func(text string) {
			piece()
			if reasoned && firstAnswer.IsZero() {
				firstAnswer = time.Now()
			}
			written.WriteString(text)
			deltas.add(text)
		}
		if radiance.CloudModel(t.c.Model) {
			// A cloud reply with nothing to show after a while says what it waits for.
			done := make(chan struct{})
			var slow sync.WaitGroup
			slow.Go(func() {
				timer := time.NewTimer(10 * time.Second)
				defer timer.Stop()
				select {
				case <-done:
				case <-timer.C:
					begins.before(func() { s.conversations.Wait(t.account, t.c.ID, "Waiting for "+radiance.CloudModelName(t.c.Model)) })
				}
			})
			out.reply, out.err = s.Chat(replying, t.c.Model, history, step.offered, write)
			close(done)
			slow.Wait()
			s.conversations.Wait(t.account, t.c.ID, "")
		} else {
			out.reply, out.err = s.localReply(replying, t.account, t.c, t.opening, held, history, step.offered, write, begins)
			if out.err == nil {
				t.opening = ""
			} else if radiance.MadeWay(out.err) {
				t.opening = pausedLine
			}
		}
		stopReply(nil)
		thinking.close()
		deltas.close()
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
			if out.err == nil && !t.early.continues(out.reply) {
				cut = errResent
			}
			if cut != nil {
				var saveErr error
				if out.kept, saveErr = t.early.abandon(out.stats); saveErr != nil {
					return out, saveErr
				}
				if out.interrupted = t.early.steered() && ctx.Err() == nil; out.interrupted || len(out.kept) > 0 {
					out.err = cut
					break
				}
				// Nothing had queued, so a reply that is whole queues as any other.
				t.early = nil
			}
		}
		// A chat with a fallback turns to it rather than wait out an outage.
		if out.err == nil || written.Len() > 0 || t.continued || attempt >= len(RetryDelays) || t.c.FallbackModel != "" && !radiance.MadeWay(out.err) {
			break
		}
		retryAfter, transient := transientChatError(ctx, out.err)
		if !transient {
			break
		}
		// What it was reasoning is lost, so writing it again is its one more try.
		t.continued = begins.hasBegun() && radiance.MadeWay(out.err)
		delay := retryDelay(attempt, retryAfter)
		slog.Warn("Chat reply failed transiently; retrying", "conversation", t.c.ID, "model", t.c.Model, "attempt", attempt+1, "delay", delay, "trace", radiance.Trace(ctx), "error", out.err)
		s.conversations.Wait(t.account, t.c.ID, s.retryLine(ctx, t.c, out.err))
		if waitErr := sleepCtx(ctx, delay); waitErr != nil {
			s.conversations.Wait(t.account, t.c.ID, "")
			return out, waitErr
		}
		held = time.Now()
	}
	out.text = written.String()
	return out, nil
}
