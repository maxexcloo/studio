package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// begin starts a turn in the conversation, on model when it names one, which becomes the
// conversation's; a preset's ID sets the conversation up as the preset does. As it starts, change returns the message the thread continues from (nil for its
// head) and the messages to append; the turn answers the last user message. When the turn ends, done
// or stopped, the next queued message starts the following one; a failed turn leaves the queue waiting.
func (s *service) begin(ctx context.Context, a store.Account, id, model string, loading func(string),
	change func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error)) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, id)
	if err != nil {
		return c, err
	}
	if c.Status == "running" {
		return c, errRunning
	}
	last := c.Turn
	chosen, err := s.Model(ctx, a, cmp.Or(model, c.Model))
	if err != nil {
		return c, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return c, assistant.ErrStopping
	}
	var after *int64
	var records []Message
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		// Another model drops the sampling and fallback a preset set with the one before.
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='running',turn=?1,error='',next='[]',updated_at=?3,
			temperature=CASE WHEN model=?2 THEN temperature END,top_p=CASE WHEN model=?2 THEN top_p END,
			fallback_model=CASE WHEN model=?2 THEN fallback_model ELSE '' END,model=?2
			WHERE id=?4 AND account_id=?5 AND model=?6 AND status<>'running' RETURNING `+fields,
			rand.Text(), chosen.ID, time.Now().UnixMilli(), c.ID, a.ID, c.Model))
		if errors.Is(err, sql.ErrNoRows) {
			return errRunning
		}
		if err != nil {
			return err
		}
		if chosen.Preset != nil {
			if err = setUp(ctx, tx, c.ID, chosen.Preset.ChatPreset); err != nil {
				return err
			}
			if c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE id=?", c.ID)); err != nil {
				return err
			}
		}
		var items []Message
		if after, items, err = change(ctx, tx, c); err != nil {
			return err
		}
		// The thread continues from there; what followed stays as another version.
		if after != nil {
			if err = setHead(ctx, tx, c.ID, *after); err != nil {
				return err
			}
		}
		if records, err = appendMessages(ctx, tx, c, items...); err != nil {
			return err
		}
		// A turn that carries on from its saved messages stays the one it was, so what it queues
		// joins the same run.
		if after == nil && len(items) == 0 && last != "" {
			c.Turn = last
			if _, err = tx.ExecContext(ctx, "UPDATE chat_conversations SET turn=? WHERE id=?", last, c.ID); err != nil {
				return err
			}
		}
		var empty bool
		if err = tx.QueryRowContext(ctx, "SELECT head=0 FROM chat_conversations WHERE id=?", c.ID).Scan(&empty); err != nil {
			return err
		}
		if empty {
			return errNoMessage
		}
		if !chosen.Capabilities.ImageInput {
			var images bool
			err = tx.QueryRowContext(ctx, branch+`SELECT COALESCE(json_array_length(value,'$.images'),0)>0 FROM chat_messages
				WHERE id IN branch AND role='user' ORDER BY id DESC LIMIT 1`, c.ID).Scan(&images)
			if err == nil && images {
				err = errBlind
			}
		}
		if err == nil && !chosen.Capabilities.Documents {
			var pdfs bool
			err = tx.QueryRowContext(ctx, branch+`SELECT EXISTS (SELECT 1 FROM json_each(chat_messages.value,'$.files') f WHERE f.value->>'mime'=?2) FROM chat_messages
				WHERE id IN branch AND role='user' ORDER BY id DESC LIMIT 1`, c.ID, pdf).Scan(&pdfs)
			if err == nil && pdfs {
				err = errDocuments
			}
		}
		return err
	})
	if err != nil {
		return c, err
	}
	// s.mu is held here, and a turn starting waits for nothing yet.
	conversationChanged.Publish(s.Publish, a.ID, c)
	if after != nil {
		messagesRemoved.Publish(s.Publish, a.ID, removedAfter{*after, c.ID})
	}
	for _, m := range records {
		messageSaved.Publish(s.Publish, a.ID, threadMessage{c.ID, m})
	}
	work, cancel := context.WithCancelCause(radiance.WithTrace(radiance.WithLoading(s.Context, loading)))
	s.running[c.ID] = cancel
	s.wg.Go(func() {
		if !radiance.CloudModel(c.Model) {
			slog.Info("Chat reply goes to Radiance", "conversation", c.ID, "model", c.Model, "trace", radiance.Trace(work))
		}
		last, err := s.reply(queue.WithRequest(work), a, c, chosen)
		s.mu.Lock()
		delete(s.running, c.ID)
		s.mu.Unlock()
		s.finish(work, a, c, last, err)
		s.learn(a.ID, c)
		if err == nil || errors.Is(context.Cause(work), errStopped) {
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
	})
	return c, nil
}

// reply answers the conversation's last user message with its model or, where that fails or refuses,
// with its fallback, which carries on from what the thread has saved under the same settings. A
// refusal stands where the fallback fails.
func (s *service) reply(ctx context.Context, a store.Account, c Conversation, chosen radiance.Model) (*Message, error) {
	backup, usable := radiance.Model{}, false
	if c.FallbackModel != "" && c.FallbackModel != c.Model {
		var err error
		if backup, err = s.Model(ctx, a, c.FallbackModel); err == nil {
			usable = true
		} else if !errors.Is(err, assistant.ErrModel) {
			slog.Warn("Chat could not look up a fallback model", "conversation", c.ID, "model", c.FallbackModel, "error", err)
		}
	}
	if !usable {
		c.FallbackModel = ""
		return s.turn(ctx, a.ID, c, chosen)
	}
	last, err := s.turn(ctx, a.ID, c, chosen)
	refused := err == nil && last != nil && radiance.Declined(last.Content, nil)
	if ctx.Err() != nil || !refused && !modelFailed(err) {
		return last, err
	}
	slog.Info("A chat's fallback model replies", "conversation", c.ID, "model", c.Model, "fallback", backup.ID, "refused", refused, "trace", radiance.Trace(ctx), "error", err)
	// What the first model streamed leaves the open thread.
	draftDropped.Publish(s.Publish, a.ID, droppedDraft{c.ID})
	c.Model, c.FallbackModel = backup.ID, ""
	other, otherErr := s.turn(radiance.Because(ctx, backup.ID, store.ReasonFallback), a.ID, c, backup)
	if refused && otherErr != nil && ctx.Err() == nil {
		draftDropped.Publish(s.Publish, a.ID, droppedDraft{c.ID})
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
	if _, ok := errors.AsType[queue.HeldError](err); ok {
		return true
	}
	return errors.Is(err, radiance.ErrRefused) || errors.Is(err, radiance.ErrEnded) || errors.Is(err, radiance.ErrUnusable) || errors.Is(err, errBlank) ||
		errors.Is(err, assistant.ErrModel) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, context.DeadlineExceeded) || radiance.Lost(err)
}

// maxRounds bounds the model-and-tool rounds in one reply.
const maxRounds = 24

// turnState is a turn under way: what its rounds send the model, and what has happened in it so far.
type turnState struct {
	s       *service
	account int64
	c       Conversation
	model   radiance.Model
	// records are the thread's messages and what the turn adds to them, and asked the person's latest.
	records []Message
	asked   string
	// system stays the same from turn to turn, and live follows the person's latest message.
	system radiance.ChatMessage
	live   string
	// tasteOn is whether the person has their taste on for Chats, not only its rules.
	tasteOn bool
	// outside are the tools of the chat's MCP servers.
	outside map[string]plugin.Tool
	// summary is the gist of the messages up to summaryTo, and summarised whether this turn wrote it.
	summary    string
	summaryTo  int64
	summarised bool
	// contextFrom is the oldest message sent, and countedStart where the last round started, -1 to count again.
	contextFrom  int64
	countedStart int
	// limit is the model's context. A cloud model's comes from its gateway's list, so a refusal as
	// too long refits once on half of it.
	limit    int
	refitted bool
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
	early *batch
}

// turn answers the conversation's last user message. Stopped or failing, it returns the text written so far.
func (s *service) turn(ctx context.Context, account int64, c Conversation, model radiance.Model) (*Message, error) {
	t := &turnState{s: s, account: account, c: c, model: model, contextFrom: c.ContextFrom, limit: model.MaxModelLen, countedStart: -1}
	defer func() {
		if t.early != nil {
			t.early.cancel(nil)
			t.early.close()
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
		a, err := s.Store.EnabledAccount(ctx, account)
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
				if err := s.save(ctx, t.account, t.c, &t.records, Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: text}, Stats: out.stats}); err != nil {
					return nil, err
				}
			}
			t.records = append(t.records, out.kept...)
			if out.interrupted {
				continue
			}
			retryAfter, transient := transientChatError(ctx, err)
			if !transient || t.continued {
				return nil, err
			}
			t.continued = true
			slog.Warn("Chat stream dropped after prompts queued; continuing once", "conversation", t.c.ID, "model", t.c.Model, "queued", len(t.early.shared.Jobs()), "error", err)
			s.wait(t.account, t.c.ID, s.retryLine(ctx, t.c, err))
			waitErr := sleepCtx(ctx, retryDelay(0, retryAfter))
			s.wait(t.account, t.c.ID, "")
			if waitErr != nil {
				return nil, waitErr
			}
			continue
		}
		// A stopped or broken reply keeps the text written so far; a transient mid-stream drop
		// saves what arrived and continues once automatically instead of stopping mid-sentence.
		if err != nil && out.text != "" {
			if !t.continued && round+1 < maxRounds {
				if retryAfter, transient := transientChatError(ctx, err); transient {
					t.continued = true
					partial := Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: out.text}, Stats: out.stats}
					if saveErr := s.save(ctx, t.account, t.c, &t.records, partial); saveErr != nil {
						return nil, saveErr
					}
					t.records = append(t.records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: continueNudge}})
					delay := retryDelay(0, retryAfter)
					slog.Warn("Chat stream dropped mid-reply; continuing once", "conversation", t.c.ID, "model", t.c.Model, "delay", delay, "trace", radiance.Trace(ctx), "error", err)
					s.wait(t.account, t.c.ID, s.retryLine(ctx, t.c, err))
					if waitErr := sleepCtx(ctx, delay); waitErr != nil {
						s.wait(t.account, t.c.ID, "")
						return nil, waitErr
					}
					s.wait(t.account, t.c.ID, "")
					continue
				}
			}
			return &Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: out.text}, Stats: out.stats}, err
		}
		if refused, ok := errors.AsType[*radiance.HTTPError](err); err != nil && !t.refitted && t.limit > 0 && ok && refused.Status == http.StatusBadRequest && tooLong.MatchString(refused.Message) {
			t.refitted, t.limit, t.countedStart = true, t.limit/2, -1
			continue
		}
		if err != nil {
			return nil, err
		}
		// The model has seen the images the tools returned, so later rounds leave them out.
		for i := range t.records {
			if t.records[i].ID == 0 && t.records[i].Content == reviewed {
				t.records[i].Images, t.records[i].Content = nil, reviewedEarlier
			}
		}
		if len(out.reply.Calls) == 0 && strings.TrimSpace(out.reply.Content) == "" {
			// An empty reply never ends a turn as finished: it is asked for once more, then the turn
			// ends with the reason, as it does at the round limit.
			if t.blank {
				return nil, errBlank
			}
			t.blank = true
			t.records = append(t.records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: blankNudge}})
			continue
		}
		if len(out.reply.Calls) == 0 {
			// A reply that says it made something in a turn that called no tool gets one more round to
			// make it, while that round still offers the generation tool.
			if _, generates := step.usable["generate"]; generates && !t.called && !t.nudged && round+1 < maxRounds-1 && claimsResults(out.reply.Content) {
				t.nudged = true
				t.records = append(t.records,
					Message{ChatMessage: out.reply},
					Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: unmadeNudge}})
				continue
			}
			return &Message{ChatMessage: out.reply, Stats: out.stats}, nil
		}
		t.called = true
		seen, asking, err := t.runCalls(ctx, step, out)
		if err != nil {
			return nil, err
		}
		// A question waits for the person's answer, which comes as their next message.
		if asking {
			return nil, nil
		}
		if len(seen) > 0 {
			// Unsaved, it has no ID, so a later round never starts its context here.
			t.records = append(t.records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: reviewed, Images: seen}})
		}
	}
	return nil, errToolRounds
}

// save saves a message to the conversation, over the one it was where it has an ID, adds it to the
// turn's records and shows it.
func (s *service) save(ctx context.Context, account int64, c Conversation, records *[]Message, m Message) error {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		m, err = putMessage(ctx, tx, c, m)
		return err
	}); err != nil {
		return err
	}
	messageSaved.Publish(s.Publish, account, threadMessage{c.ID, m})
	*records = append(*records, m)
	return nil
}

// markContext records the oldest message a turn sent its model, so the thread can show where
// earlier ones fell outside the model's context.
func (s *service) markContext(ctx context.Context, account int64, id string, from int64) {
	var c Conversation
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET context_from=? WHERE id=? AND account_id=? RETURNING `+fields,
			from, id, account))
		return err
	})
	if err != nil {
		slog.Warn("Save where a chat's context starts", "conversation", id, "error", err)
		return
	}
	s.changed(account, c)
}
