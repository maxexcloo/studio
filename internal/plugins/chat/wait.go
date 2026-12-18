package chat

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
)

// holdPoll and holdLimit are the queue's: how often a reply that hasn't started asks Radiance why,
// and how long it may wait before it fails with that reason.
var holdPoll, holdLimit = queue.HoldPoll, queue.HoldLimit

// waitingForModel is a reply Radiance holds for no reason its fleet gives.
const waitingForModel = "Waiting for the model"

// localReply answers with a Radiance model as the queue runs a job: until the first token it says
// on the conversation why Radiance holds the reply (loading the model, waiting for memory), sends it
// again after a refusal for memory's Retry-After, and fails with the reason once it has waited holdLimit
// since start. begun reports whether the model has sent anything yet.
func (s *service) localReply(ctx context.Context, account int64, c Conversation, model radiance.Model, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begun *atomic.Bool) (radiance.ChatMessage, error) {
	name := map[string]string{model.ID: model.Metadata.Name}
	defer s.wait(account, c.ID, "")
	// Radiance names the model it loads for the reply, as the queue shows a loading job.
	shown := radiance.Loading(ctx)
	ctx = radiance.WithLoading(ctx, func(loading string) {
		if shown != nil {
			shown(loading)
		}
		s.wait(account, c.ID, "Loading "+cmp.Or(name[loading], radiance.ModelName(loading)))
	})
	reason := queue.HoldReason(s.Radiance, c.Model)
	for {
		attempt, stop := context.WithCancelCause(ctx)
		done := make(chan struct{})
		var watch sync.WaitGroup
		watch.Go(func() {
			ticker := time.NewTicker(holdPoll)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-ticker.C:
				}
				if begun.Load() {
					s.wait(account, c.ID, "")
					return
				}
				// A poll that finds no reason keeps what the reply last showed, such as Loading.
				if why := reason(attempt); why != "" {
					s.wait(account, c.ID, why)
				}
				if time.Since(start) >= holdLimit {
					s.mu.Lock()
					why, _, _ := strings.Cut(s.waiting[c.ID], " · ")
					s.mu.Unlock()
					stop(queue.HeldError{Why: cmp.Or(why, waitingForModel)})
					return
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
		if err == nil || begun.Load() {
			return reply, err
		}
		// Only a refusal for memory is worth waiting for; any other refusal ends the reply with its reason.
		again, ok := radiance.Again(err)
		refused, is := errors.AsType[*radiance.HTTPError](err)
		if !ok || !is || refused.Code != "insufficient_memory" || time.Since(start)+again >= holdLimit {
			return reply, err
		}
		s.wait(account, c.ID, queue.WaitingForMemory)
		slog.Info("Chat waits for Radiance", "conversation", c.ID, "model", c.Model, "for", again, "error", err)
		select {
		case <-ctx.Done():
			return reply, context.Cause(ctx)
		case <-time.After(again):
		}
	}
}

// inputTokens counts a prompt's tokens on a Radiance model. Radiance answers only once the model
// is open, so for one that isn't the conversation shows it loading first; the count ends with the
// reason once the reply has waited holdLimit since start.
func (s *service) inputTokens(ctx context.Context, account int64, c Conversation, model radiance.Model, open bool, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	why := waitingForModel
	if !open {
		why = "Loading " + cmp.Or(model.Metadata.Name, radiance.ModelName(model.ID))
		s.wait(account, c.ID, why)
	}
	counting, cancel := context.WithDeadlineCause(ctx, start.Add(holdLimit), queue.HeldError{Why: why})
	defer cancel()
	tokens, err := s.Radiance.InputTokens(counting, c.Model, messages, tools)
	if err != nil && counting.Err() != nil {
		err = context.Cause(counting)
	}
	return tokens, err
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
	c.Waiting = why
	s.Publish(account, "conversation.changed", c)
}
