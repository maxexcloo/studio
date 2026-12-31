package runner

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
)

// enhance rewrites the call's prompts together as b.how says, once those that repeat or refer back are
// reworded, and queues them. Where they can't be rewritten none queues, and the model hears why, as a job of
// the composer's fails rather than run as typed.
func (b *Batch) enhance(list []string) (any, error) {
	checked := list
	args, _ := json.Marshal(map[string][]string{"prompts": list, "set_aside": b.aside})
	if check := (promptlist.Check{Before: b.before, Said: b.said, Repeat: b.repeat}); check.Flawed(b.c, string(args)) {
		checked = promptlist.Of(string(b.s.writer.Checked(b.ctx, b.a, b.c, args, check)))
	}
	b.mu.Lock()
	b.given, b.final, b.negatives = slices.Clone(list), slices.Clone(checked), make([]string, len(list))
	var at []int
	var rewriting []string
	for i, prompt := range list {
		switch {
		case i >= promptlist.Max:
			b.rejected[i] = tooMany
		case len(promptlist.Repeats(b.c.Variety, b.cut, []string{prompt}, promptlist.AllAsked(b.c, b.said))) > 0:
			b.rejected[i] = alreadyCut
		default:
			at, rewriting = append(at, i), append(rewriting, checked[i])
		}
	}
	b.mu.Unlock()
	if len(at) == 0 {
		return b.Finish(nil)
	}
	b.s.conversations.Wait(b.a.ID, b.c.ID, enhancingLine)
	defer b.s.conversations.Wait(b.a.ID, b.c.ID, "")
	made, guide, err := b.s.writer.Enhanced(b.ctx, b.a, b.c, b.args, *b.how, rewriting, b.said)
	switch {
	case b.parent.Err() != nil:
		return nil, context.Cause(b.parent)
	case b.Steered():
		return b.Finish(nil)
	case err != nil:
		slog.Warn("Chat could not enhance a call's prompts", "conversation", b.c.ID, "error", err)
		return map[string]string{"error": assistant.Unenhanced(err)}, nil
	}
	if b.how.Rewrites() {
		b.writtenTo, b.guided = guide, true
	}
	b.mu.Lock()
	for i, place := range at {
		b.final[place], b.negatives[place] = made[i].Prompt, made[i].Negative
	}
	b.mu.Unlock()
	for _, place := range at {
		b.ready <- place
	}
	return b.Finish(nil)
}

// enhancingLine is what the chat shows while its prompts are rewritten.
const enhancingLine = "Enhancing prompts"

// Why a prompt of a call never queues.
var tooMany = fmt.Sprintf("one call queues at most %d prompts; queue the rest in further calls", promptlist.Max)

const alreadyCut = "already queued by the call that was cut short"

// negated are arguments with the negative prompt written for the prompt at i, if any was.
func (b *Batch) negated(i int, arguments json.RawMessage) json.RawMessage {
	b.mu.Lock()
	defer b.mu.Unlock()
	if i >= len(b.negatives) || b.negatives[i] == "" {
		return arguments
	}
	args := map[string]json.RawMessage{}
	_ = json.Unmarshal(arguments, &args)
	args["negative_prompt"], _ = json.Marshal(b.negatives[i])
	out, _ := json.Marshal(args)
	return out
}

// without are arguments less those named.
func without(arguments json.RawMessage, names ...string) json.RawMessage {
	var args map[string]json.RawMessage
	if json.Unmarshal(arguments, &args) != nil {
		return arguments
	}
	for _, name := range names {
		delete(args, name)
	}
	out, _ := json.Marshal(args)
	return out
}
