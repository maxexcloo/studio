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
// on the conversation why Radiance holds the reply (loading the model unless it is open, waiting for
// memory), sends it again after a refusal for memory's Retry-After, and fails with the reason once it
// has waited holdLimit since start. begun reports whether the model has sent anything yet.
func (s *service) localReply(ctx context.Context, account int64, c Conversation, open bool, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begun *atomic.Bool) (radiance.ChatMessage, error) {
	defer s.wait(account, c.ID, "")
	name := s.modelName(ctx, c.Model)
	loading := ""
	if !open {
		loading = loadingLine(name)
	}
	// Radiance names the model it loads for the reply, as the queue shows a loading job.
	shown := radiance.Loading(ctx)
	ctx = radiance.WithLoading(ctx, func(model string) {
		if shown != nil {
			shown(model)
		}
		s.wait(account, c.ID, loadingLine(name))
	})
	reason := queue.HoldReason(s.Radiance, s.Store, c.Model)
	for {
		s.wait(account, c.ID, loading)
		attempt, stop := context.WithCancelCause(ctx)
		done := make(chan struct{})
		var watch sync.WaitGroup
		// check asks Radiance's fleet why it holds the reply, as soon as it is sent and every holdPoll.
		check := func() bool {
			if begun.Load() {
				s.wait(account, c.ID, "")
				return false
			}
			// A check that finds no reason keeps what the reply last showed, such as Loading.
			if why, _ := reason(attempt); why != "" {
				s.wait(account, c.ID, named(why, name))
			}
			if time.Since(start) >= holdLimit {
				stop(s.held(c.ID))
				return false
			}
			return true
		}
		watch.Go(func() {
			ticker := time.NewTicker(holdPoll)
			defer ticker.Stop()
			for check() {
				select {
				case <-done:
					return
				case <-ticker.C:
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
	slog.Info("Chat waits for Radiance", "conversation", c.ID, "model", c.Model, "for", again, "error", err)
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
// is open, so for one that isn't the conversation shows it loading first; a refusal for memory is
// waited out as for the reply, and the count ends with the reason once the reply has waited
// holdLimit since start.
func (s *service) inputTokens(ctx context.Context, account int64, c Conversation, open bool, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	shown := ""
	if !open {
		shown = loadingLine(s.modelName(ctx, c.Model))
	}
	counting, cancel := context.WithDeadline(ctx, start.Add(holdLimit))
	defer cancel()
	for {
		s.wait(account, c.ID, shown)
		tokens, err := s.Radiance.InputTokens(counting, c.Model, messages, tools)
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

// promptsSoFar counts the finished entries of "prompts" in a generate call's arguments, which may
// still be streaming.
func promptsSoFar(arguments string) int {
	decoder := json.NewDecoder(strings.NewReader(arguments))
	depth, count, inside := 0, 0, false
	for {
		token, err := decoder.Token()
		if err != nil {
			return count
		}
		switch token := token.(type) {
		case json.Delim:
			if token == '{' || token == '[' {
				depth++
				continue
			}
			if depth--; inside {
				return count
			}
		case string:
			if inside {
				count++
			} else if depth == 1 && token == "prompts" {
				inside = true
			}
		}
	}
}

// named is a reason Radiance's fleet gives, with a loading model named name, as the picker names
// it: a pool's member loads under the pool's name.
func named(why, name string) string {
	if !strings.HasPrefix(why, "Loading ") {
		return why
	}
	if _, detail, ok := strings.Cut(why, " · "); ok {
		return loadingLine(name) + " · " + detail
	}
	return loadingLine(name)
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
