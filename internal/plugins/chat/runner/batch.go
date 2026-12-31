package runner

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
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/tools"
)

// errSteered ends a batch whose prompts are still being written when the person sends a message
// into the reply.
var errSteered = errors.New("The person sent a message")

// A Batch queues one generate call's prompts as each is written, as one run. The thread's result
// for the call lists the jobs so far and is saved in the transaction that queues each prompt, so
// whatever ends the reply, even a restart, the model knows which prompts are queued.
type Batch struct {
	s *Service
	batchCall
	a accounts.Account
	c wire.Conversation

	// parent is the turn's context; ctx also ends when a steer cuts the batch short.
	parent, ctx context.Context
	cancel      context.CancelCauseFunc
	written     *writer.Writings
	// always are the words Taste has every prompt include, which a batch shares on purpose.
	always string
	// shared is what the tool keeps between the prompts' calls.
	shared *tools.Batch
	// sceneGuides are the prompting guides the call's scenes are written to, which a call for scenes sets
	// (scened) before any is ready.
	sceneGuides []string
	scened      bool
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
	// stands are the prompts whose words are settled, by position, which the others are compared with.
	stands map[int]bool

	// saving is held while a prompt queues or the reply is saved, so the thread has one of each. The
	// rest is the queueing goroutine's until it ends, but for whole, which says all of the reply is
	// saved.
	saving sync.Mutex
	whole  bool
	copies map[string]int
	queued []int
	// told is what the model hears of the picture the rest follow, led whether they do and tries how many
	// were to be it. holding says it is being made.
	told    string
	led     bool
	tries   int
	holding atomic.Bool
	out     any
	refused string
	result  wire.Message
	pending []wire.Message
	closed  bool
	// late is a streamed call once it is whole.
	late StreamedCall
}

// batchCall is the generate call a batch queues.
type batchCall struct {
	id   string
	tool plugin.Tool
	// args are the call's arguments, ready for the tool; its prompts and titles queue apart.
	args json.RawMessage
	// asked is the message the call answers, which safety reads, and said all the person's messages,
	// which its prompts keep to.
	asked string
	said  []string
	// before are the thread's earlier prompts, and cut those of a call cut short in this turn,
	// which never queue again.
	before, cut []string
	repeat      bool
	// person says one person runs through the call's pictures, so the first made is the others' reference.
	person bool
	// same says the same people run through its prompts, whether or not a picture is there to follow.
	same bool
	// total is how many prompts the call has, or 0 while that isn't known.
	total int
	// tell is the call's result as the model reads it.
	tell func(result any) string
	// rerun is a run the person asked for from a call's card, which no message cuts short.
	rerun bool

	// answer is the reply a call still being written belongs to, saved with its first job, which
	// shown then tells; settings are the call's as its model gave them, and halt ends the reply.
	answer   *wire.Message
	shown    *atomic.Bool
	settings map[string]json.RawMessage
	halt     func(error)
}

func (s *Service) newBatch(ctx context.Context, a accounts.Account, c wire.Conversation, call batchCall) *Batch {
	b := &Batch{s: s, batchCall: call, a: a, c: c, parent: ctx, was: cmp.Or(assistant.MenuText(call.asked, 60), c.Title),
		ready: make(chan int, promptlist.Max), worked: make(chan struct{}), rejected: map[int]string{}, stands: map[int]bool{}, copies: map[string]int{}}
	if b.written = writer.WritingsOf(ctx); b.written == nil {
		ctx, b.written = writer.WithWritings(ctx, c.Model)
	}
	b.ctx, b.cancel = context.WithCancelCause(ctx)
	b.shared = &tools.Batch{Record: b.record, Pictured: call.person}
	b.always = s.always(ctx, a)
	if b.tell == nil {
		b.tell = func(result any) string {
			raw, _ := json.Marshal(result)
			return string(raw)
		}
	}
	if !call.rerun {
		s.mu.Lock()
		s.batches[c.ID] = b
		s.mu.Unlock()
	}
	go b.work()
	return b
}

// Steer stops the batch a conversation's reply is writing, if any, so the person's message is
// read before more queues.
func (s *Service) Steer(id string) {
	s.mu.Lock()
	b := s.batches[id]
	s.mu.Unlock()
	if b == nil {
		return
	}
	b.cancel(errSteered)
	if b.halt != nil {
		b.halt(errSteered)
	}
}

// End ends a batch whose turn has, whatever of it is on its way.
func (b *Batch) End() {
	b.cancel(nil)
	b.close()
}

// Queued is how many jobs the batch's prompts have queued.
func (b *Batch) Queued() int { return len(b.shared.Jobs()) }

// Saved is the ID of the thread's result for the call, or 0 while none is saved.
func (b *Batch) Saved() int64 { return b.result.ID }

// Written is who wrote the call's prompts.
func (b *Batch) Written() *writer.Writings { return b.written }

// Steered reports whether a message of the person's ended the batch.
func (b *Batch) Steered() bool { return errors.Is(context.Cause(b.ctx), errSteered) }

// run writes a call's scenes, or takes the prompts it gives, queues each as it is ready and returns
// what the model hears of the call. It fails only when a stop ends the turn.
func (b *Batch) run(scenes int) (any, error) {
	defer b.close()
	list := promptlist.Of(string(b.args))
	b.total = len(list)
	var brief writer.SceneBrief
	if scenes > 0 {
		b.total = scenes
		// Titles name prompts the call gave, which scenes replace.
		var args map[string]json.RawMessage
		if json.Unmarshal(b.args, &args) == nil {
			delete(args, "titles")
			b.args, _ = json.Marshal(args)
		}
		var err error
		if brief, err = b.s.writer.SceneBrief(b.ctx, b.a, b.c, b.args, scenes); err != nil {
			if b.parent.Err() != nil {
				return nil, context.Cause(b.parent)
			}
			return map[string]string{"error": err.Error()}, nil
		}
		b.sceneGuides, b.scened = brief.Guides, true
	}
	if refusal := b.check(b.total); refusal != "" {
		if b.parent.Err() != nil {
			return nil, context.Cause(b.parent)
		}
		return map[string]string{"error": refusal}, nil
	}
	if scenes == 0 {
		for _, prompt := range list {
			b.add(prompt)
		}
		return b.Finish(nil)
	}
	return b.Finish(b.s.writer.EachScene(b.ctx, b.a, b.c, brief, scenes, func(_ int, prompt string) { b.add(prompt) }))
}

// check has the tool check the call's settings for a number of prompts, and returns why it refuses
// them, or "".
func (b *Batch) check(prompts int) string {
	out, err := b.s.callTool(b.shared.Checking(b.ctx, prompts), b.a, b.c, b.asked, "generate", b.tool, b.arguments([]string{"A picture"}, nil))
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
func (b *Batch) arguments(prompts, titles []string) json.RawMessage {
	args := map[string]json.RawMessage{}
	_ = json.Unmarshal(b.args, &args)
	delete(args, "titles")
	if slices.ContainsFunc(titles, func(t string) bool { return t != "" }) {
		args["titles"], _ = json.Marshal(titles)
	}
	out, _ := promptlist.With(args, prompts)
	return out
}

// title is the call's own title for the prompt at i, or "".
func (b *Batch) title(i int) string {
	var args struct{ Titles []string }
	_ = json.Unmarshal(b.args, &args)
	if i < len(args.Titles) {
		return strings.TrimSpace(args.Titles[i])
	}
	return ""
}

// add takes the call's next prompt. One that stands on its own queues at once; one that repeats an
// earlier prompt or refers back is reworded first, without holding up those after it.
func (b *Batch) add(prompt string) {
	b.mu.Lock()
	i := len(b.given)
	b.given, b.final = append(b.given, prompt), append(b.final, prompt)
	switch {
	case i >= promptlist.Max:
		b.rejected[i] = fmt.Sprintf("one call queues at most %d prompts; queue the rest in further calls", promptlist.Max)
	case len(promptlist.Repeats(b.c.Variety, b.cut, []string{prompt}, promptlist.AllAsked(b.c, b.said))) > 0:
		b.rejected[i] = "already queued by the call that was cut short"
	}
	_, rejected := b.rejected[i]
	so, _ := json.Marshal(map[string][]string{"prompts": b.given})
	b.mu.Unlock()
	if rejected {
		return
	}
	check := promptlist.Check{Before: b.before, Said: b.said, Repeat: b.repeat, From: i, Always: b.always, Same: b.same}
	flawed := check.Flawed(b.c, string(so))
	if !flawed {
		if _, alike := b.settle(check, i, prompt); !alike {
			b.ready <- i
			return
		}
	}
	b.checking.Go(func() {
		if flawed {
			prompt = promptlist.Of(string(b.s.writer.Checked(b.ctx, b.a, b.c, so, check)))[i]
		}
		b.ownWords(check, i, prompt)
		b.ready <- i
	})
}

// settle has the prompt at i run in these words, unless they are stock among those that already stand.
func (b *Batch) settle(check promptlist.Check, i int, prompt string) (promptlist.Stock, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	var others []string
	for at := range b.stands {
		if at != i {
			others = append(others, b.final[at])
		}
	}
	total := max(len(b.given), cmp.Or(b.total, StreamedCall{settings: b.settings}.Expected()))
	stock, alike := check.Stock(b.c, prompt, others, total)
	if !alike {
		b.final[i], b.stands[i] = prompt, true
	}
	return stock, alike
}

// ownRewrites is how many times a prompt is written again for stock wording: once, and once more where that
// brought wording another of the batch has just been given too.
const ownRewrites = 2

// ownWords settles the prompt at i, written again while it shares stock wording. One that can't be, or still
// does after ownRewrites, runs as it is.
func (b *Batch) ownWords(check promptlist.Check, i int, prompt string) {
	for range ownRewrites {
		stock, alike := b.settle(check, i, prompt)
		if !alike {
			return
		}
		args, _ := json.Marshal(map[string][]string{"prompts": {prompt}})
		own, err := b.s.writer.OwnWords(b.ctx, b.a, b.c, args, stock, b.said)
		if err != nil {
			if b.ctx.Err() == nil {
				slog.Warn("Chat could not write a prompt in words of its own", "conversation", b.c.ID, "error", err)
			}
			break
		}
		prompt = own
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.final[i], b.stands[i] = prompt, true
}

// always are the words Taste has every prompt of a chat include.
func (s *Service) always(ctx context.Context, a accounts.Account) string {
	steering, err := s.Always(ctx, a.ID, "chats")
	if err != nil {
		slog.Warn("Chat could not read what Taste always includes", "error", err)
	}
	return strings.Join(steering.Always.Phrases(), "\n")
}

// samePeople reports whether the same people run through a call's prompts: one it says does, or its saved
// characters, whom the prompts may describe alike.
func samePeople(said bool, args json.RawMessage) bool {
	var given struct{ Characters []string }
	_ = json.Unmarshal(args, &given)
	return said || len(given.Characters) > 0
}

// work queues the prompts that are ready, one at a time, until the batch ends.
func (b *Batch) work() {
	defer close(b.worked)
	if b.answer != nil {
		// A call still being written has its settings checked here, so its model isn't held up.
		if b.refused = b.check(1); b.refused != "" {
			b.cancel(errors.New(b.refused))
		}
	}
	for i := range b.ready {
		if b.ctx.Err() == nil {
			b.followFirst()
		}
		if b.ctx.Err() == nil {
			b.queue(i)
		}
	}
}

// queue queues the prompt at i, with its place in the thread's result.
func (b *Batch) queue(i int) {
	b.saving.Lock()
	defer b.saving.Unlock()
	b.mu.Lock()
	prompt := b.final[i]
	b.mu.Unlock()
	had := len(b.shared.Jobs())
	b.pending = nil
	b.queued = append(b.queued, i)
	ctx := b.ctx
	if b.scened {
		ctx = tools.WithGuides(ctx, b.sceneGuides)
	}
	out, err := b.s.callTool(jobrequest.WithRunTitle(b.shared.Queueing(ctx, b.copies[prompt]), b.was), b.a, b.c, b.asked, "generate", b.tool,
		b.arguments([]string{b.following(prompt)}, []string{b.title(i)}))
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
		if err := b.s.Store.Write(ctx, func(tx *sql.Tx) error { return b.record(ctx, tx, nil) }); err != nil {
			slog.Warn("Save what a chat's call queued", "conversation", b.c.ID, "error", err)
			return
		}
	}
	b.show()
}

// record saves the thread's result for the call as it stands once jobs are queued, for a reply cut
// short after them, and the reply itself while its model still writes it.
func (b *Batch) record(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
	b.pending = nil
	var pending []wire.Message
	if b.answer != nil && !b.whole {
		reply, err := conversations.PutMessage(ctx, tx, b.c, b.soFar())
		if err != nil {
			return err
		}
		pending = append(pending, reply)
	}
	m := b.result
	m.ChatMessage = radiance.ChatMessage{Role: "tool", ToolCallID: b.id, Content: b.tell(b.unfinished(append(b.shared.Jobs(), jobs...), cutShort))}
	m.Writers = b.written.Models(string(b.arguments(b.queuedAsGiven(), nil)))
	saved, err := conversations.PutMessage(ctx, tx, b.c, m)
	if err == nil {
		b.pending = append(pending, saved)
	}
	return err
}

// show takes the messages just saved as the thread's.
func (b *Batch) show() {
	for _, m := range b.pending {
		if m.Role == "tool" {
			b.result = m
		} else {
			b.answer = &m
			// What the reply said is in its message now.
			b.shown.Store(true)
			b.s.conversations.DropDraft(b.c.ID)
		}
		conversations.MessageSaved.Publish(b.s.Publish, b.a.ID, wire.ThreadMessage{ConversationID: b.c.ID, Message: m})
	}
}

// queuedAsGiven are the prompts queued so far, as the call gave them.
func (b *Batch) queuedAsGiven() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]string, len(b.queued))
	for i, at := range b.queued {
		out[i] = b.given[at]
	}
	return out
}

// What the model hears of a call whose prompts did not all queue.
const (
	cutShort     = "This call was cut short."
	cutBySteer   = "The person sent a message while this call's prompts were being written, so it stopped there; follow their message."
	cutByOrder   = "This call gave %s after its prompts, so those already queued run without it. Give every other argument before prompts."
	cutByWriter  = "Studio could not write the rest of these scenes; write each prompt that is left yourself in prompts."
	neverAgain   = " The prompts in queued will be made: never queue them again. Queue what is left only if the request still wants it."
	noneCutSteer = "The person sent a message before any of these queued; follow their message."
)

// unfinished is the call's result while only these jobs of it have queued, why it has no more and
// which of its prompts they are, as the call gave them.
func (b *Batch) unfinished(jobs []jobs.Job, why string) map[string]any {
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
	so := fmt.Sprintf(" %d of its prompts queued.", len(b.queued))
	if b.total > 0 {
		so = fmt.Sprintf(" %d of its %d prompts queued.", len(b.queued), b.total)
	}
	return map[string]any{"jobs": list, "queued": b.queuedAsGiven(), "unfinished": why + so + neverAgain}
}

// close waits for the prompts on their way to queue and ends the batch. It is safe to repeat.
func (b *Batch) close() {
	if b.closed {
		return
	}
	b.closed = true
	b.checking.Wait()
	close(b.ready)
	<-b.worked
	b.cancel(nil)
	b.s.mu.Lock()
	if b.s.batches[b.c.ID] == b {
		delete(b.s.batches, b.c.ID)
	}
	b.s.mu.Unlock()
	b.s.conversations.Wait(b.a.ID, b.c.ID, "")
}

// Finish ends the batch once every prompt is with it, wrote being why the rest could not be
// written, and returns what the model hears of the call. It fails only when a stop ends the turn.
func (b *Batch) Finish(wrote error) (any, error) {
	b.close()
	steered, late := b.Steered(), errors.Is(context.Cause(b.ctx), errLate)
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
	case len(jobs) > 0 && late:
		return b.with(turnedDown, b.unfinished(jobs, fmt.Sprintf(cutByOrder, strings.Join(b.late.afterwards(), ", ")))), nil
	case len(jobs) > 0 && errors.Is(context.Cause(b.ctx), errFirstStopped):
		return b.with(turnedDown, b.unfinished(jobs, cutByFirst)), nil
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
		return map[string]string{"error": writer.ErrScenes.Error()}, nil
	case b.refused != "":
		return map[string]string{"error": b.refused}, nil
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
func (b *Batch) name(jobs []jobs.Job) {
	ids := make([]int64, len(jobs))
	for i, j := range jobs {
		ids[i] = j.ID
	}
	prompts := make([]string, len(b.queued))
	for i, at := range b.queued {
		prompts[i] = b.final[at]
	}
	b.nameLate(ids)
	b.s.nameUnnamed(b.a, b.c, b.asked, b.args, prompts, ids, b.was)
}

// rejection is a prompt the tool turned down, numbered from 1.
type rejection struct {
	Prompt int    `json:"prompt"`
	Title  string `json:"title,omitempty"`
	Reason string `json:"reason"`
}

// turnedDown lists the prompts turned down, in order.
func (b *Batch) turnedDown() []rejection {
	out := make([]rejection, 0, len(b.rejected))
	for _, i := range slices.Sorted(maps.Keys(b.rejected)) {
		out = append(out, rejection{i + 1, b.title(i), b.rejected[i]})
	}
	return out
}

// with is a result with the prompts turned down and what became of one person beside it, leaving the tool's own copy as it is.
func (b *Batch) with(turnedDown []rejection, result map[string]any) map[string]any {
	result = maps.Clone(result)
	if len(turnedDown) > 0 {
		result["rejected"] = turnedDown
	}
	if b.told != "" {
		result["samePerson"] = b.told
	}
	return result
}
