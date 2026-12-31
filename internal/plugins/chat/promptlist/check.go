package promptlist

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A Check is what a generate call's prompts are checked against: the thread's earlier
// prompts, all the person has said in it, and whether they asked for the same again. The call's
// prompts before From are already on their way, so they are only checked against.
type Check struct {
	Before []string
	Said   []string
	Repeat bool
	From   int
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

// Latest is the last of the person's messages, or "".
func Latest(said []string) string {
	if len(said) == 0 {
		return ""
	}
	return said[len(said)-1]
}

// AllAsked is everything the person has asked for in a chat, whose words any of its prompts may share.
func AllAsked(c wire.Conversation, said []string) string {
	return strings.Join(said, "\n") + "\n" + c.Instructions
}
