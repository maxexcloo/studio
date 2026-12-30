package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// streamedCall is as much of a generate call's arguments as has come.
type streamedCall struct {
	// settings are the arguments given before prompts, and late the names of those after it.
	settings map[string]json.RawMessage
	late     map[string]json.RawMessage
	// prompts are those finished, which mixed says are not all text.
	prompts []string
	mixed   bool
}

// readCall reads a generate call's arguments, which may still be streaming.
func readCall(arguments string) streamedCall {
	call := streamedCall{settings: map[string]json.RawMessage{}, late: map[string]json.RawMessage{}}
	decoder := json.NewDecoder(strings.NewReader(arguments))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return call
	}
	into := call.settings
	for decoder.More() {
		token, err := decoder.Token()
		name, ok := token.(string)
		if err != nil || !ok {
			return call
		}
		if name == "prompts" && len(call.prompts) == 0 {
			if token, err := decoder.Token(); err != nil || token != json.Delim('[') {
				call.mixed = err == nil
				return call
			}
			for decoder.More() {
				var prompt *string
				if err := decoder.Decode(&prompt); err != nil || prompt == nil {
					_, wrong := errors.AsType[*json.UnmarshalTypeError](err)
					call.mixed = wrong || err == nil
					return call
				}
				call.prompts = append(call.prompts, *prompt)
			}
			if _, err := decoder.Token(); err != nil {
				return call
			}
			into = call.late
			continue
		}
		var value json.RawMessage
		if decoder.Decode(&value) != nil {
			return call
		}
		into[name] = value
	}
	return call
}

// number is a whole-number setting, or 0.
func (c streamedCall) number(name string) int {
	var n int
	_ = json.Unmarshal(c.settings[name], &n)
	return n
}

// queues reports whether the call's prompts can queue as each is finished: it makes several, and
// gave its settings before them. A call gives total last of those, so one that has given it has
// given the rest.
func (c streamedCall) queues() bool {
	if len(c.prompts) == 0 || c.mixed || c.number("total") < 2 {
		return false
	}
	raw, _ := json.Marshal(c.settings)
	if calls.Unclear(string(raw)) {
		return false
	}
	for name := range c.settings {
		switch strings.ToLower(name) {
		case "prompt", "prompts", "scenes", "dry_run":
			return false
		}
	}
	return true
}

// expected is how many prompts the call's total comes to, or 0 where it doesn't say.
func (c streamedCall) expected() int {
	var models []string
	_ = json.Unmarshal(c.settings["models"], &models)
	each := max(1, c.number("count")) * max(1, len(models))
	if total := c.number("total"); total%each == 0 && total/each >= len(c.prompts) {
		return total / each
	}
	return 0
}

// afterwards are the settings, A–Z, that a call gave too late for the prompts already queued. Its
// title and notes still name the run, and repeat only spares prompts a rewrite.
func (c streamedCall) afterwards() []string {
	return slices.DeleteFunc(slices.Sorted(maps.Keys(c.late)), func(name string) bool {
		return slices.Contains([]string{"notes", "repeat", "title", "titles"}, name)
	})
}

// errResent ends a reply whose model started it again after some of its prompts queued.
var errResent = fmt.Errorf("%w: it started again", radiance.ErrEnded)

// errLate ends a batch whose call gave settings after its prompts.
var errLate = errors.New("The call gave settings after its prompts")

// streamedBatch starts queueing the prompts of a generate call its model is still writing, as the
// person's request, with the text the reply has said. It returns nil for a call that queues once
// it is whole, as one that needs the person's word does.
func (s *service) streamedBatch(ctx context.Context, a store.Account, c wire.Conversation, call radiance.ChatCall, given streamedCall, tool plugin.Tool,
	records []wire.Message, asked, said string, shown *atomic.Bool, halt func(error)) *batch {
	raw, err := json.Marshal(given.settings)
	if err != nil || !given.queues() || !calls.Allowed("generate", tool, a) || calls.Asks(tool, string(raw)) {
		return nil
	}
	args, err := s.calls.WithCharacters(ctx, a.ID, c.ID, "generate", calls.Tidied("generate", raw))
	if err != nil {
		return nil
	}
	var own struct{ Repeat bool }
	if json.Unmarshal(raw, &own) != nil {
		return nil
	}
	s.preloadGenerateModel(ctx, a, args)
	before, theirs := writer.AskedBefore(records, nil)
	return s.newBatch(ctx, a, c, batchCall{id: call.ID, tool: tool, args: args, asked: asked, said: theirs, before: before,
		cut: queuedBeforeCut(records), repeat: own.Repeat, halt: halt, settings: given.settings, shown: shown,
		answer: &wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: radiance.WithoutThinking(said)}}})
}

// take adds the call's prompts that have finished since the last.
func (b *batch) take(prompts []string) {
	b.mu.Lock()
	had := len(b.given)
	b.mu.Unlock()
	for _, prompt := range prompts[min(had, len(prompts)):] {
		b.add(prompt)
	}
}

// continues reports whether a finished reply is the one the batch's prompts came from, rather than
// one its model started again.
func (b *batch) continues(reply radiance.ChatMessage) bool {
	if len(reply.Calls) == 0 || reply.Calls[0].ID != b.id || reply.Calls[0].Function.Name != "generate" {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	prompts := readCall(reply.Calls[0].Function.Arguments).prompts
	return len(prompts) >= len(b.given) && slices.Equal(prompts[:len(b.given)], b.given)
}

// soFar is the reply as it stands with the prompts queued so far, b.saving held.
func (b *batch) soFar() wire.Message {
	args := maps.Clone(b.settings)
	args["prompts"], _ = json.Marshal(b.queuedAsGiven())
	raw, _ := json.Marshal(args)
	m := *b.answer
	m.Calls = []radiance.ChatCall{{ID: b.id, Type: "function", Function: radiance.ChatFunction{Name: "generate", Arguments: string(raw)}}}
	return m
}

// saveReply saves the finished reply over what the thread shows of it.
func (b *batch) saveReply(ctx context.Context, records *[]wire.Message, m wire.Message) error {
	b.saving.Lock()
	defer b.saving.Unlock()
	m.ID = b.answer.ID
	if err := b.conversations.Save(ctx, b.a.ID, b.c, records, m); err != nil {
		return err
	}
	saved := (*records)[len(*records)-1]
	b.answer, b.whole, b.total = &saved, true, len(readCall(m.Calls[0].Function.Arguments).prompts)
	return nil
}

// complete takes the finished call's last prompts and reports whether the batch queues them. A call
// that turned out to give settings after its prompts queues whole instead while none has queued.
func (b *batch) complete(arguments string) bool {
	call := readCall(arguments)
	b.late = call
	if late := call.afterwards(); len(late) > 0 || calls.Unclear(arguments) {
		b.cancel(errLate)
		b.close()
		return len(b.shared.Jobs()) > 0
	}
	b.conversations.Wait(b.a.ID, b.c.ID, writer.WritingPrompts(len(call.prompts), len(call.prompts)))
	b.take(call.prompts)
	return true
}

// abandon ends the batch of a reply that did not finish and, where prompts of it had queued, returns
// the reply and result the thread keeps for them; the model reads there which they are.
func (b *batch) abandon(stats *wire.Stats) ([]wire.Message, error) {
	b.cancel(radiance.ErrEnded)
	b.close()
	jobs := b.shared.Jobs()
	if len(jobs) == 0 {
		return nil, nil
	}
	b.name(jobs)
	if b.parent.Err() != nil {
		// They are saved as they were when the last prompt queued.
		return []wire.Message{*b.answer, b.result}, nil
	}
	why := cutShort
	if b.steered() {
		why = cutBySteer
	}
	reply, result := b.soFar(), b.result
	reply.Stats, result.Content = stats, b.tell(b.unfinished(jobs, why))
	if err := b.Store.Write(b.parent, func(tx *sql.Tx) (err error) {
		if reply, err = conversations.PutMessage(b.parent, tx, b.c, reply); err == nil {
			result, err = conversations.PutMessage(b.parent, tx, b.c, result)
		}
		return err
	}); err != nil {
		return nil, err
	}
	for _, m := range []wire.Message{reply, result} {
		conversations.MessageSaved.Publish(b.Publish, b.a.ID, wire.ThreadMessage{ConversationID: b.c.ID, Message: m})
	}
	return []wire.Message{reply, result}, nil
}

// nameLate names the run by the title its call gave after its prompts, if it did.
func (b *batch) nameLate(jobs []int64) {
	var title, notes string
	_ = json.Unmarshal(b.late.late["title"], &title)
	_ = json.Unmarshal(b.late.late["notes"], &notes)
	if title = strings.TrimSpace(title); title == "" || len(title) > store.MaxTitle {
		return
	}
	if err := b.applyName(context.WithoutCancel(b.parent), b.a, jobs, b.was, title, notes); err != nil {
		slog.Warn("Chat could not name a run", "conversation", b.c.ID, "error", err)
	}
}

// queuedBeforeCut are the prompts that generate calls cut short since the person's latest message
// had queued by then.
func queuedBeforeCut(records []wire.Message) []string {
	from := 0
	for i, m := range records {
		if m.Role == "user" && m.ID != 0 {
			from = i
		}
	}
	var out []string
	for _, m := range records[from:] {
		var result struct {
			Unfinished string
			Queued     []string
		}
		if m.Role != "tool" || !strings.Contains(m.Content, `"unfinished"`) || json.Unmarshal([]byte(m.Content), &result) != nil {
			continue
		}
		out = append(out, result.Queued...)
	}
	return out
}
