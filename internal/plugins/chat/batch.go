package chat

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// maxPrompts is how many prompts one generate call queues.
const maxPrompts = 100

// errSteered ends a batch whose prompts are still being written when the person sends a message
// into the reply.
var errSteered = errors.New("The person sent a message")

// A batch queues one generate call's prompts as each is written, as one run. The thread's result
// for the call lists the jobs so far and is saved in the transaction that queues each prompt, so
// whatever ends the reply, even a restart, the model knows which prompts are queued.
type batch struct {
	*service
	batchCall
	a store.Account
	c Conversation

	// parent is the turn's context; ctx also ends when a steer cuts the batch short.
	parent, ctx context.Context
	cancel      context.CancelCauseFunc
	// shared is what the tool keeps between the prompts' calls.
	shared *tools.Batch
	// was is the title an unnamed run queues under until it is named.
	was string

	// ready passes the prompts that passed their checks to the one goroutine that queues them;
	// checking counts those still being reworded.
	ready    chan int
	checking sync.WaitGroup
	worked   chan struct{}

	// mu guards the prompts: as the call gave them, as they queue, and why any was turned down.
	mu       sync.Mutex
	given    []string
	final    []string
	rejected map[int]string

	// Only the goroutine that queues uses these until it ends.
	copies  map[string]int
	queued  []int
	out     any
	result  Message
	pending *Message
}

// batchCall is the generate call a batch queues.
type batchCall struct {
	id   string
	tool plugin.Tool
	// args are the call's arguments, ready for the tool; its prompts and titles queue apart.
	args json.RawMessage
	// asked is the message the call answers, which safety reads, and request the words its prompts
	// may keep to.
	asked, request string
	// before are the thread's earlier prompts, and cut those of a call cut short in this turn,
	// which never queue again.
	before, cut []string
	repeat      bool
	// total is how many prompts the call has, or 0 while that isn't known.
	total int
	// tell is the call's result as the model reads it.
	tell func(result any) string
	// rerun is a run the person asked for from a call's card, which no message cuts short.
	rerun bool
}

func (s *service) newBatch(ctx context.Context, a store.Account, c Conversation, call batchCall) *batch {
	b := &batch{service: s, batchCall: call, a: a, c: c, parent: ctx, was: cmp.Or(menuText(call.asked, 60), c.Title),
		ready: make(chan int, maxPrompts), worked: make(chan struct{}), rejected: map[int]string{}, copies: map[string]int{}}
	b.ctx, b.cancel = context.WithCancelCause(ctx)
	b.shared = &tools.Batch{Record: b.record}
	if b.tell == nil {
		b.tell = func(result any) string {
			raw, _ := json.Marshal(result)
			return string(raw)
		}
	}
	if !call.rerun {
		s.mu.Lock()
		if s.batches == nil {
			s.batches = map[string]*batch{}
		}
		s.batches[c.ID] = b
		s.mu.Unlock()
	}
	go b.work()
	return b
}

// steerBatch stops the batch a conversation's reply is writing, if any, so the person's message is
// read before more queues.
func (s *service) steerBatch(id string) {
	s.mu.Lock()
	b := s.batches[id]
	s.mu.Unlock()
	if b != nil {
		b.cancel(errSteered)
	}
}

// run writes a call's scenes, or takes the prompts it gives, queues each as it is ready and returns
// what the model hears of the call. It fails only when a stop ends the turn.
func (b *batch) run(scenes int) (any, error) {
	list := generatePrompts(string(b.args))
	b.total = len(list)
	var messages [][]radiance.ChatMessage
	if scenes > 0 {
		b.total = scenes
		// Titles name prompts the call gave, which scenes replace.
		var args map[string]json.RawMessage
		if json.Unmarshal(b.args, &args) == nil {
			delete(args, "titles")
			b.args, _ = json.Marshal(args)
		}
		var err error
		if messages, err = b.scenePrompts(b.ctx, b.a, b.c, b.args, scenes); err != nil {
			b.close()
			if b.parent.Err() != nil {
				return nil, context.Cause(b.parent)
			}
			return map[string]string{"error": err.Error()}, nil
		}
	}
	if refusal := b.check(b.total); refusal != "" {
		b.close()
		if b.parent.Err() != nil {
			return nil, context.Cause(b.parent)
		}
		return map[string]string{"error": refusal}, nil
	}
	if scenes == 0 {
		for _, prompt := range list {
			b.add(prompt)
		}
		return b.finish(nil)
	}
	wrote := b.progress(b.a, b.c, scenes)
	return b.finish(b.eachPrompt(b.ctx, b.a, b.writerModel(b.ctx, b.a, b.c.Model), messages, func(_ int, prompt string) {
		wrote()
		b.add(prompt)
	}))
}

// check has the tool check the call's settings for a number of prompts, and returns why it refuses
// them, or "".
func (b *batch) check(prompts int) string {
	out, err := b.callTool(b.shared.Checking(b.ctx, prompts), b.a, b.c, b.asked, "generate", b.tool, b.arguments([]string{"A picture"}, nil))
	if err != nil {
		return err.Error()
	}
	return refusal(out)
}

// refusal is why a tool refused a call callTool ran, or "".
func refusal(result any) string {
	failed, _ := result.(map[string]string)
	return failed["error"]
}

// arguments are the call's with these prompts, each titled where titles names it, in place of its own.
func (b *batch) arguments(prompts, titles []string) json.RawMessage {
	args := map[string]json.RawMessage{}
	_ = json.Unmarshal(b.args, &args)
	delete(args, "titles")
	if slices.ContainsFunc(titles, func(t string) bool { return t != "" }) {
		args["titles"], _ = json.Marshal(titles)
	}
	out, _ := withPrompts(args, prompts)
	return out
}

// title is the call's own title for the prompt at i, or "".
func (b *batch) title(i int) string {
	var args struct{ Titles []string }
	_ = json.Unmarshal(b.args, &args)
	if i < len(args.Titles) {
		return strings.TrimSpace(args.Titles[i])
	}
	return ""
}

// add takes the call's next prompt. One that stands on its own queues at once; one that repeats an
// earlier prompt, shares most others' opening or ending or refers back is reworded first, without
// holding up those after it.
func (b *batch) add(prompt string) {
	b.mu.Lock()
	i := len(b.given)
	b.given, b.final = append(b.given, prompt), append(b.final, prompt)
	switch {
	case i >= maxPrompts:
		b.rejected[i] = fmt.Sprintf("one call queues at most %d prompts; queue the rest in further calls", maxPrompts)
	case slices.ContainsFunc(b.cut, func(other string) bool { return overlap(prompt, other, nil) >= samePrompt }):
		b.rejected[i] = "already queued by the call that was cut short"
	}
	_, rejected := b.rejected[i]
	so, _ := json.Marshal(map[string][]string{"prompts": b.given})
	b.mu.Unlock()
	if rejected {
		return
	}
	check := promptCheck{before: b.before, request: b.batchCall.request, repeat: b.repeat, from: i}
	if !check.flawed(b.c, string(so)) {
		b.ready <- i
		return
	}
	b.checking.Go(func() {
		fixed := generatePrompts(string(b.checked(b.ctx, b.a, b.c, so, check)))[i]
		b.mu.Lock()
		b.final[i] = fixed
		b.mu.Unlock()
		b.ready <- i
	})
}

// work queues the prompts that are ready, one at a time, until the batch ends.
func (b *batch) work() {
	defer close(b.worked)
	for i := range b.ready {
		if b.ctx.Err() == nil {
			b.queue(i)
		}
	}
}

// queue queues the prompt at i, with its place in the thread's result.
func (b *batch) queue(i int) {
	b.mu.Lock()
	prompt := b.final[i]
	b.mu.Unlock()
	had := len(b.shared.Jobs())
	b.pending = nil
	b.queued = append(b.queued, i)
	out, err := b.callTool(queue.WithRunTitle(b.shared.Queueing(b.ctx, b.copies[prompt]), b.was), b.a, b.c, b.asked, "generate", b.tool,
		b.arguments([]string{prompt}, []string{b.title(i)}))
	b.copies[prompt]++
	if len(b.shared.Jobs()) == had {
		b.queued = b.queued[:len(b.queued)-1]
		if why := refusal(out); err == nil && why != "" {
			b.mu.Lock()
			b.rejected[i] = why
			b.mu.Unlock()
		}
		return
	}
	if err == nil && refusal(out) == "" {
		b.out = out
	}
	if b.pending == nil {
		// The jobs are an identical call's from moments ago, so no saving of theirs recorded them.
		ctx := context.WithoutCancel(b.ctx)
		if err := b.Store.Write(ctx, func(tx *sql.Tx) error { return b.record(ctx, tx, nil) }); err != nil {
			slog.Warn("Save what a chat's call queued", "conversation", b.c.ID, "error", err)
			return
		}
	}
	b.show()
}

// record saves the thread's result for the call as it stands once jobs are queued, for a reply cut
// short after them.
func (b *batch) record(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
	m := b.result
	m.ChatMessage = radiance.ChatMessage{Role: "tool", ToolCallID: b.id, Content: b.tell(b.unfinished(append(b.shared.Jobs(), jobs...), cutShort))}
	saved, err := putMessage(ctx, tx, b.c, m)
	if err == nil {
		b.pending = &saved
	}
	return err
}

// show takes the result just saved as the thread's.
func (b *batch) show() {
	b.result = *b.pending
	messageSaved.Publish(b.Publish, b.a.ID, threadMessage{b.c.ID, b.result})
}

// What the model hears of a call whose prompts did not all queue.
const (
	cutShort     = "This call was cut short."
	cutBySteer   = "The person sent a message while this call's prompts were being written, so it stopped there; follow their message."
	cutByWriter  = "Studio could not write the rest of these scenes; write each prompt that is left yourself in prompts."
	neverAgain   = " The prompts in queued will be made: never queue them again. Queue what is left only if the request still wants it."
	noneCutSteer = "The person sent a message before any of these queued; follow their message."
)

// unfinished is the call's result while only these jobs of it have queued, why it has no more and
// which of its prompts they are, as the call gave them.
func (b *batch) unfinished(jobs []store.Job, why string) map[string]any {
	type job struct {
		ID     int64  `json:"id"`
		Kind   string `json:"kind"`
		Model  string `json:"model"`
		Status string `json:"status"`
	}
	list := make([]job, len(jobs))
	for i, j := range jobs {
		list[i] = job{j.ID, j.Kind, j.Model, j.Status}
	}
	b.mu.Lock()
	queued := make([]string, len(b.queued))
	for i, at := range b.queued {
		queued[i] = b.given[at]
	}
	b.mu.Unlock()
	so := fmt.Sprintf(" %d of its prompts queued.", len(b.queued))
	if b.total > 0 {
		so = fmt.Sprintf(" %d of its %d prompts queued.", len(b.queued), b.total)
	}
	return map[string]any{"jobs": list, "queued": queued, "unfinished": why + so + neverAgain}
}

// close waits for the prompts on their way to queue and ends the batch.
func (b *batch) close() {
	b.checking.Wait()
	close(b.ready)
	<-b.worked
	b.service.mu.Lock()
	if b.batches[b.c.ID] == b {
		delete(b.batches, b.c.ID)
	}
	b.service.mu.Unlock()
	b.wait(b.a.ID, b.c.ID, "")
}

// finish ends the batch once every prompt is with it, wrote being why the rest could not be
// written, and returns what the model hears of the call. It fails only when a stop ends the turn.
func (b *batch) finish(wrote error) (any, error) {
	b.close()
	steered := errors.Is(context.Cause(b.ctx), errSteered)
	b.cancel(nil)
	jobs := b.shared.Jobs()
	if len(jobs) > 0 {
		b.name(jobs)
	}
	if b.parent.Err() != nil {
		return nil, context.Cause(b.parent)
	}
	if wrote != nil && !steered {
		slog.Warn("Chat could not write a batch's scenes", "conversation", b.c.ID, "error", wrote)
	}
	turnedDown := b.turnedDown()
	switch {
	case len(jobs) > 0 && steered && len(b.queued)+len(turnedDown) < max(b.total, len(b.given)):
		return b.with(turnedDown, b.unfinished(jobs, cutBySteer)), nil
	case len(jobs) > 0 && wrote != nil:
		return b.with(turnedDown, b.unfinished(jobs, cutByWriter)), nil
	case len(jobs) > 0:
		// Counting what is ahead of the last prompt's jobs can fail once they are saved.
		out, ok := b.out.(map[string]any)
		if !ok {
			out = b.unfinished(jobs, "")
			delete(out, "unfinished")
			delete(out, "queued")
		}
		return b.with(turnedDown, out), nil
	case steered:
		return map[string]string{"error": noneCutSteer}, nil
	case wrote != nil:
		return map[string]string{"error": errScenes.Error()}, nil
	case len(turnedDown) == 1:
		return map[string]string{"error": turnedDown[0].Reason}, nil
	}
	reasons := make([]string, len(turnedDown))
	for i, r := range turnedDown {
		reasons[i] = fmt.Sprintf("prompt %d: %s", r.Prompt, r.Reason)
	}
	return map[string]string{"error": strings.Join(reasons, "; ")}, nil
}

// name titles the run its call left unnamed, as runTool does.
func (b *batch) name(jobs []store.Job) {
	ids := make([]int64, len(jobs))
	for i, j := range jobs {
		ids[i] = j.ID
	}
	prompts := make([]string, len(b.queued))
	for i, at := range b.queued {
		prompts[i] = b.final[at]
	}
	b.nameUnnamed(b.a, b.c, b.asked, b.args, prompts, ids, b.was)
}

// rejection is a prompt the tool turned down, numbered from 1.
type rejection struct {
	Prompt int    `json:"prompt"`
	Title  string `json:"title,omitempty"`
	Reason string `json:"reason"`
}

// turnedDown lists the prompts turned down, in order.
func (b *batch) turnedDown() []rejection {
	out := make([]rejection, 0, len(b.rejected))
	for _, i := range slices.Sorted(maps.Keys(b.rejected)) {
		out = append(out, rejection{i + 1, b.title(i), b.rejected[i]})
	}
	return out
}

// with is a result with the prompts turned down beside it, leaving the tool's own copy as it is.
func (b *batch) with(turnedDown []rejection, result map[string]any) map[string]any {
	result = maps.Clone(result)
	if len(turnedDown) > 0 {
		result["rejected"] = turnedDown
	}
	return result
}
