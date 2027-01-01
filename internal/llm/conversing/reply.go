package conversing

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Reply gets a reply out of a chat's Model, saying on its conversation what that waits for.
type Reply struct {
	Texts choosing.Writers
	Model string
	// Conversation is the chat's ID, for the log.
	Conversation string
	// Show says on the conversation what the reply waits for, or clears it, and Shown is what it says now.
	Show  func(why string)
	Shown func() string
	Hold  Hold
}

// Hold is how the queue treats a request Radiance holds, which a reply does too.
type Hold struct {
	// Why is why Radiance holds the reply, or "", and Follow shows that as it changes until ctx ends.
	Why    func(ctx context.Context) string
	Follow func(ctx context.Context, show func(why string))
	// Poll is how often a reply that hasn't started asks why, LoadPoll how often once there is a reason, and Limit how
	// long it may wait before it fails with Fail's error for that reason.
	Poll, LoadPoll, Limit time.Duration
	Fail                  func(why string) error
	// Card and Memory are how a wait for room on a graphics card or in the machine's memory reads.
	Card, Memory string
}

// Effort is the reasoning effort a reply asks for: the person's choice, else low on a cloud
// model, which would otherwise think longest, and a local model's own default.
func Effort(model, thinking string) string {
	if thinking == "" && modelnames.IsCloud(model) {
		return "low"
	}
	return strings.Replace(thinking, "off", "none", 1)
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

// Answer has the model answer messages, showing what it waits for until begins says it has begun: a cloud model
// after a while, a local one as local does.
func (r Reply) Answer(ctx context.Context, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begins *Beginning) (radiance.ChatMessage, error) {
	if !modelnames.IsCloud(r.Model) {
		return r.local(ctx, opening, start, messages, tools, delta, begins)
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
			begins.before(func() { r.Show("Waiting for " + modelnames.FromCloudID(r.Model)) })
		}
	})
	reply, err := r.Texts.Chat(ctx, r.Model, messages, tools, delta)
	close(done)
	slow.Wait()
	r.Show("")
	return reply, err
}

// local answers with a Radiance model as the queue runs a job: until the first token it says
// on the conversation why Radiance holds the reply (opening, until Radiance gives a reason: loading
// the model unless it is open), sends it again after a refusal for memory's Retry-After, and fails with the reason once it
// has waited Hold.Limit since start. begins knows once the model has sent anything.
func (r Reply) local(ctx context.Context, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string), begins *Beginning) (radiance.ChatMessage, error) {
	defer r.Show("")
	name := r.Texts.Name(ctx, r.Model)
	// Radiance names the model it loads for the reply, as the queue shows a loading job.
	shown := radiance.Loading(ctx)
	look := make(chan struct{}, 1)
	ctx = radiance.WithLoading(ctx, func(model string) {
		if shown != nil {
			shown(model)
		}
		begins.before(func() {
			if !r.showsLoad(name) {
				r.Show(LoadingLine(name))
			}
		})
		select {
		case look <- struct{}{}:
		default:
		}
	})
	for {
		r.Show(opening)
		attempt, stop := context.WithCancelCause(ctx)
		done := make(chan struct{})
		var watch sync.WaitGroup
		// held is the reason, once it has waited too long.
		var held error
		// check asks Radiance's fleet why it holds the reply, as soon as it is sent, as Radiance says it
		// loads the model and every Hold.Poll, or LoadPoll while there is a reason.
		check := func() (waits, goes bool) {
			if begins.HasBegun() {
				return false, false
			}
			why := r.Hold.Why(attempt)
			ended := false
			yet := begins.before(func() {
				// A check that finds no reason keeps what the reply last showed, such as Loading.
				if why != "" {
					r.Show(named(why, name))
				}
				if ended = time.Since(start) >= r.Hold.Limit; ended {
					held = r.held()
					stop(held)
				}
			})
			return why != "", yet && !ended
		}
		watch.Go(func() {
			for {
				waits, goes := check()
				if !goes {
					return
				}
				next := r.Hold.Poll
				if waits {
					next = min(next, r.Hold.LoadPoll)
				}
				select {
				case <-done:
					return
				case <-look:
				case <-time.After(next):
				}
			}
		})
		reply, err := asking.Ask(attempt, r.Texts.Radiance, r.Model, messages, tools, delta)
		close(done)
		watch.Wait()
		if held != nil && context.Cause(attempt) == held {
			stop(nil)
			return reply, held
		}
		stop(nil)
		if err == nil || begins.HasBegun() {
			return reply, err
		}
		if err = r.WaitForMemory(ctx, start, err); err != nil {
			return reply, err
		}
	}
}
