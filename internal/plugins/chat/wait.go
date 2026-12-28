package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
)

// holdPoll and holdLimit are the queue's: how often a reply that hasn't started asks Radiance why,
// and how long it may wait before it fails with that reason.
var holdPoll, holdLimit = queue.HoldPoll, queue.HoldLimit

// waitingForModel is a reply Radiance holds for no reason its fleet gives.
const waitingForModel = "Waiting for the model"

// beginning is a reply its model has yet to begin. What it waits for shows only until then, so a check
// that began earlier never replaces what the conversation shows of the reply itself.
type beginning struct {
	mu    sync.Mutex
	begun bool
}

// begin says the model has sent something, running clear the first time.
func (b *beginning) begin(clear func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.begun {
		b.begun = true
		clear()
	}
}

// before runs do unless the reply has begun, holding its beginning up meanwhile, and reports whether
// it did.
func (b *beginning) before(do func()) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.begun {
		do()
	}
	return !b.begun
}

func (b *beginning) hasBegun() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.begun
}

// localReply answers with a Radiance model as the queue runs a job: until the first token it says
// on the conversation why Radiance holds the reply (opening, until Radiance gives a reason: loading
// the model unless it is open), sends it again after a refusal for memory's Retry-After, and fails with the reason once it
// has waited holdLimit since start. begins knows once the model has sent anything.
func (s *service) localReply(ctx context.Context, account int64, c Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begins *beginning) (radiance.ChatMessage, error) {
	defer s.wait(account, c.ID, "")
	name := s.modelName(ctx, c.Model)
	// Radiance names the model it loads for the reply, as the queue shows a loading job.
	shown := radiance.Loading(ctx)
	look := make(chan struct{}, 1)
	ctx = radiance.WithLoading(ctx, func(model string) {
		if shown != nil {
			shown(model)
		}
		begins.before(func() {
			if !s.showsLoad(c.ID, name) {
				s.wait(account, c.ID, loadingLine(name))
			}
		})
		select {
		case look <- struct{}{}:
		default:
		}
	})
	reason := queue.HoldReason(s.Radiance, s.Store, c.Model)
	for {
		s.wait(account, c.ID, opening)
		attempt, stop := context.WithCancelCause(ctx)
		done := make(chan struct{})
		var watch sync.WaitGroup
		// check asks Radiance's fleet why it holds the reply, as soon as it is sent, as Radiance says it
		// loads the model and every holdPoll, or LoadPoll while there is a reason.
		check := func() (held, goes bool) {
			if begins.hasBegun() {
				return false, false
			}
			why, _ := reason(attempt)
			ended := false
			waits := begins.before(func() {
				// A check that finds no reason keeps what the reply last showed, such as Loading.
				if why != "" {
					s.wait(account, c.ID, named(why, name))
				}
				if ended = time.Since(start) >= holdLimit; ended {
					stop(s.held(c.ID))
				}
			})
			return why != "", waits && !ended
		}
		watch.Go(func() {
			for {
				held, goes := check()
				if !goes {
					return
				}
				next := holdPoll
				if held {
					next = min(next, queue.LoadPoll)
				}
				select {
				case <-done:
					return
				case <-look:
				case <-time.After(next):
				}
			}
		})
		reply, err := s.Radiance.Chat(attempt, c.Model, messages, tools, delta)
		close(done)
		watch.Wait()
		if held, ok := errors.AsType[queue.HeldError](context.Cause(attempt)); ok {
			stop(nil)
			return reply, held
		}
		stop(nil)
		if err == nil || begins.hasBegun() {
			return reply, err
		}
		if err = s.waitForMemory(ctx, account, c, start, err); err != nil {
			return reply, err
		}
	}
}

// waitForMemory waits out a refusal for memory's Retry-After, showing so on the conversation, and
// returns nil to send the request again; any other refusal, or a wait past holdLimit since start,
// returns the refusal to end the reply with its reason.
func (s *service) waitForMemory(ctx context.Context, account int64, c Conversation, start time.Time, err error) error {
	again, ok := radiance.Again(err)
	refused, is := errors.AsType[*radiance.HTTPError](err)
	if !ok || !is || refused.Code != "insufficient_memory" || time.Since(start)+again >= holdLimit {
		return err
	}
	s.wait(account, c.ID, queue.WaitingForCard)
	slog.Info("Chat waits for Radiance", "conversation", c.ID, "model", c.Model, "for", again, "trace", radiance.Trace(ctx), "error", err)
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-time.After(again):
		return nil
	}
}

// held is the reply's failure once it has waited holdLimit, named for what the conversation shows.
func (s *service) held(id string) queue.HeldError {
	s.mu.Lock()
	why, _, _ := strings.Cut(s.waiting[id], " · ")
	s.mu.Unlock()
	return queue.HeldError{Why: cmp.Or(why, waitingForModel)}
}

// inputTokens counts a prompt's tokens on a Radiance model. Radiance answers only once the model
// is open, so for one that isn't the conversation shows opening first; a refusal for memory is
// waited out as for the reply, and the count ends with the reason once the reply has waited
// holdLimit since start.
func (s *service) inputTokens(ctx context.Context, account int64, c Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	counting, cancel := context.WithDeadline(ctx, start.Add(holdLimit))
	defer cancel()
	for {
		s.wait(account, c.ID, opening)
		tokens, err := s.countWhileHeld(counting, account, c, messages, tools)
		if err == nil {
			return tokens, nil
		}
		if counting.Err() == nil {
			if err = s.waitForMemory(counting, account, c, start, err); err == nil {
				continue
			}
		}
		switch {
		case ctx.Err() != nil:
			return 0, context.Cause(ctx)
		case counting.Err() != nil:
			return 0, s.held(c.ID)
		}
		return 0, err
	}
}

// countWhileHeld counts as inputTokens does, showing meanwhile why Radiance holds the count.
func (s *service) countWhileHeld(ctx context.Context, account int64, c Conversation, messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	following, stop := context.WithCancel(ctx)
	var follow sync.WaitGroup
	defer follow.Wait()
	defer stop()
	follow.Go(func() {
		name := s.modelName(following, c.Model)
		queue.FollowLoad(following, queue.HoldReason(s.Radiance, s.Store, c.Model), func(why string) {
			if why != "" {
				s.wait(account, c.ID, named(why, name))
			}
		})
	})
	return s.Radiance.InputTokens(ctx, c.Model, messages, tools)
}

// pausedLine is a reply cut short because its model made way for another, until that model is back.
const pausedLine = "Paused for another model"

// retryLine says a reply that failed with err is tried again.
func (s *service) retryLine(ctx context.Context, c Conversation, err error) string {
	if radiance.MadeWay(err) {
		return pausedLine
	}
	return "Retrying " + s.displayModelName(ctx, c.Model) + "…"
}

// loadingLine says the model named name loads.
func loadingLine(name string) string {
	return "Loading " + name
}

// writingPrompts says a generate call's prompts are being written, with how many are done, of total
// where that is known.
func writingPrompts(done, total int) string {
	switch {
	case total > 1:
		return fmt.Sprintf("Writing prompts · %d of %d", done, total)
	case done > 0 && total == 0:
		return fmt.Sprintf("Writing prompts · %d done", done)
	}
	return "Writing prompts"
}

// named is a reason Radiance's fleet gives, with a model it loads or restores named name, as the
// picker names it: a pool's member loads under the pool's name.
func named(why, name string) string {
	verb, _, _ := strings.Cut(why, " ")
	if verb != "Loading" && verb != "Restoring" {
		return why
	}
	if _, detail, ok := strings.Cut(why, " · "); ok {
		name += " · " + detail
	}
	return verb + " " + name
}

// showsLoad reports whether the conversation already shows the model named name loading or being
// restored, perhaps with how far that is.
func (s *service) showsLoad(id, name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	why := s.waiting[id]
	return why != "" && why == named(why, name) && why != queue.WaitingForCard && why != queue.WaitingForMemory
}

// modelName names the Radiance model id as the picker does, or by its ID read as words when
// Radiance or the Library can't say.
func (s *service) modelName(ctx context.Context, id string) string {
	model := radiance.Model{ID: id}
	if raw, err := s.Radiance.Models(ctx); err == nil {
		var catalogue struct{ Data []radiance.Model }
		if json.Unmarshal(raw, &catalogue) == nil {
			if i := slices.IndexFunc(catalogue.Data, func(m radiance.Model) bool { return m.ID == id }); i >= 0 {
				model = catalogue.Data[i]
			}
		}
	}
	return radiance.NameOfCard(ctx, s.Store, id, model)
}

// wait shows on the conversation what its reply waits for, or clears it.
func (s *service) wait(account int64, id, why string) {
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
	c, err := s.lookup(ctx, account, id)
	if err != nil {
		return
	}
	s.changed(account, c)
}

// changed publishes the conversation as it now stands, with what its reply waits for, and returns it.
func (s *service) changed(account int64, c Conversation) Conversation {
	s.mu.Lock()
	c.Waiting = s.waiting[c.ID]
	s.mu.Unlock()
	conversationChanged.Publish(s.Publish, account, c)
	return c
}
