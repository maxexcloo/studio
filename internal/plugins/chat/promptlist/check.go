package promptlist

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// A Check is what a generate call's prompts are checked against: the thread's earlier
// prompts, all the person has said in it, and whether they asked for the same again. The call's
// prompts before From are already on their way, so they are only checked against.
type Check struct {
	Before []string
	Said   []string
	Repeat bool
	From   int
	// Same says the same people run through the call, whom its prompts describe alike on purpose.
	Same bool
}

// Stock are the phrases the prompt at i shares with a third of a call of total prompts, and never fewer than
// three, which asked doesn't have: the wording a batch comes out alike by. The first to say one keep it, so none
// waits for those after it. Its opening, which holds what was asked for, and a prompt in sections aren't read.
func (p Check) Stock(c wire.Conversation, prompts []string, i, total int, asked string) []string {
	if p.Repeat || p.Same || c.Variety == "low" || h3.Marked(prompts[i]) {
		return nil
	}
	rest := func(prompt string) string {
		_, after := wording.Opening(prompt)
		return after
	}
	others := make([]string, i)
	for at, prompt := range prompts[:i] {
		others[at] = rest(prompt)
	}
	return wording.Shared(rest(prompts[i]), others, asked, max(3, (total+2)/3)-1)
}

// Alike reports whether any of a call's prompts has stock wording.
func (p Check) Alike(c wire.Conversation, args string) bool {
	list, asked := Of(args), AllAsked(c, p.Said)
	for i := range list {
		if len(p.Stock(c, list, i, len(list), asked)) > 0 {
			return true
		}
	}
	return false
}

// Repeating are the positions of prompts that repeat an earlier one.
func (p Check) Repeating(c wire.Conversation, args string) []int {
	if p.Repeat {
		return nil
	}
	return slices.DeleteFunc(Repeats(c.Variety, p.Before, Of(args), AllAsked(c, p.Said)), func(i int) bool { return i < p.From })
}

// Leaning are the positions of prompts that refer to another, such as "the same woman".
func (p Check) Leaning(args string) []int {
	return slices.DeleteFunc(refersBack(args), func(i int) bool { return i < p.From })
}

// refersBack are the 0-based positions of a generate call's prompts that refer to another prompt
// or an earlier turn.
func refersBack(arguments string) []int {
	var out []int
	for i, prompt := range Of(arguments) {
		if prompts.RefersBack(prompt) != "" {
			out = append(out, i)
		}
	}
	return out
}

// Flawed reports whether a writer's Checked would reword any prompt.
func (p Check) Flawed(c wire.Conversation, args string) bool {
	return len(p.Repeating(c, args))+len(p.Leaning(args)) > 0
}

// AskedBefore are the prompts of the thread's generate calls and those before one in its reply, and the
// person's messages, oldest first.
func AskedBefore(records []wire.Message, calls []radiance.ChatCall) (before, said []string) {
	calls = slices.Clone(calls)
	for _, m := range records {
		calls = append(calls, m.Calls...)
		// Pictures a tool returned, which have no ID, come with words that aren't the person's.
		if m.Role == "user" && m.ID != 0 && m.Content != "" {
			said = append(said, m.Content)
		}
	}
	return Earlier(calls), said
}

// AllAsked is everything the person has asked for in a chat, whose words any of its prompts may share.
func AllAsked(c wire.Conversation, said []string) string {
	return strings.Join(said, "\n") + "\n" + c.Instructions
}
