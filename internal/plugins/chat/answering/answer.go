package answering

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
)

// ThinkingEffort is the reasoning effort a reply asks for: the person's choice, else low on a cloud
// model, which would otherwise think longest, and a local model's own default.
func ThinkingEffort(c wire.Conversation) string {
	if c.Thinking == "" && modelnames.IsCloud(c.Model) {
		return "low"
	}
	return strings.Replace(c.Thinking, "off", "none", 1)
}

// Beginning is a reply its model has yet to begin. What it waits for shows only until then, so a check
// that began earlier never replaces what the conversation shows of the reply itself.
type Beginning struct {
	mu    sync.Mutex
	begun bool
}

// Begin says the model has sent something, running clear the first time.
func (b *Beginning) Begin(clear func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.begun {
		b.begun = true
		clear()
	}
}

// before runs do unless the reply has begun, holding its beginning up meanwhile, and reports whether
// it did.
func (b *Beginning) before(do func()) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.begun {
		do()
	}
	return !b.begun
}

func (b *Beginning) HasBegun() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.begun
}

// Answer has the conversation's model answer messages, showing on the conversation what it waits for until
// begins says it has begun: a cloud model after a while, a local one as localReply does.
func (s *Service) Answer(ctx context.Context, account int64, c wire.Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begins *Beginning) (radiance.ChatMessage, error) {
	if !modelnames.IsCloud(c.Model) {
		return s.localReply(ctx, account, c, opening, start, messages, tools, delta, begins)
	}
	// A cloud reply with nothing to show after a while says what it waits for.
	done := make(chan struct{})
	var slow sync.WaitGroup
	slow.Go(func() {
		timer := time.NewTimer(10 * time.Second)
		defer timer.Stop()
		select {
		case <-done:
		case <-timer.C:
			begins.before(func() { s.shows.Wait(account, c.ID, "Waiting for "+modelnames.FromCloudID(c.Model)) })
		}
	})
	reply, err := s.Texts().Chat(ctx, c.Model, messages, tools, delta)
	close(done)
	slow.Wait()
	s.shows.Wait(account, c.ID, "")
	return reply, err
}

// localReply answers with a Radiance model as the queue runs a job: until the first token it says
// on the conversation why Radiance holds the reply (opening, until Radiance gives a reason: loading
// the model unless it is open), sends it again after a refusal for memory's Retry-After, and fails with the reason once it
// has waited HoldLimit since start. begins knows once the model has sent anything.
func (s *Service) localReply(ctx context.Context, account int64, c wire.Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begins *Beginning) (radiance.ChatMessage, error) {
	defer s.shows.Wait(account, c.ID, "")
	name := s.Texts().Name(ctx, c.Model)
	// Radiance names the model it loads for the reply, as the queue shows a loading job.
	shown := radiance.Loading(ctx)
	look := make(chan struct{}, 1)
	ctx = radiance.WithLoading(ctx, func(model string) {
		if shown != nil {
			shown(model)
		}
		begins.before(func() {
			if !s.showsLoad(c.ID, name) {
				s.shows.Wait(account, c.ID, LoadingLine(name))
			}
		})
		select {
		case look <- struct{}{}:
		default:
		}
	})
	reason := fleet.HoldReason(s.Radiance, s.Store.Models, c.Model)
	for {
		s.shows.Wait(account, c.ID, opening)
		attempt, stop := context.WithCancelCause(ctx)
		done := make(chan struct{})
		var watch sync.WaitGroup
		// check asks Radiance's fleet why it holds the reply, as soon as it is sent, as Radiance says it
		// loads the model and every HoldPoll, or LoadPoll while there is a reason.
		check := func() (held, goes bool) {
			if begins.HasBegun() {
				return false, false
			}
			why, _ := reason(attempt)
			ended := false
			waits := begins.before(func() {
				// A check that finds no reason keeps what the reply last showed, such as Loading.
				if why != "" {
					s.shows.Wait(account, c.ID, named(why, name))
				}
				if ended = time.Since(start) >= HoldLimit; ended {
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
				next := HoldPoll
				if held {
					next = min(next, fleet.LoadPoll)
				}
				select {
				case <-done:
					return
				case <-look:
				case <-time.After(next):
				}
			}
		})
		reply, err := asking.Ask(attempt, s.Radiance, c.Model, messages, tools, delta)
		close(done)
		watch.Wait()
		if held, ok := errors.AsType[fleet.HeldError](context.Cause(attempt)); ok {
			stop(nil)
			return reply, held
		}
		stop(nil)
		if err == nil || begins.HasBegun() {
			return reply, err
		}
		if err = s.WaitForMemory(ctx, account, c, start, err); err != nil {
			return reply, err
		}
	}
}
