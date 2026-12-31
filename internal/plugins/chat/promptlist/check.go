package promptlist

import (
	"slices"
	"strings"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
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
	// Always are the words Taste has every prompt include. Same says the same people run through the call, whom
	// its prompts describe alike on purpose.
	Always string
	Same   bool
}

// Stock is wording a prompt shares with others of its call that nobody asked for.
type Stock struct {
	Phrases []string `json:"phrases,omitempty"`
	Opening string   `json:"opening,omitempty"`
}

// leastShared is how many prompts of a call share something before it is stock: a third of them, and three.
func leastShared(prompts int) int { return max(3, (prompts+2)/3) }

// Stock is what prompt would share with a third of a call of total prompts, others being those of it that
// already stand, and whether it shares any. The first to say something keep it, so they never wait for the rest.
func (p Check) Stock(c wire.Conversation, prompt string, others []string, total int) (Stock, bool) {
	if p.Repeat || p.Same || c.Variety == "low" {
		return Stock{}, false
	}
	phrases, opening := wording.Stock(prompt, others, AllAsked(c, p.Said)+"\n"+p.Always, leastShared(total)-1)
	return Stock{phrases, opening}, len(phrases) > 0 || opening != ""
}

// Alike reports whether any of a call's prompts shares stock wording with those before it.
func (p Check) Alike(c wire.Conversation, args string) bool {
	list := Of(args)
	for i, prompt := range list {
		if _, alike := p.Stock(c, prompt, list[:i], len(list)); alike {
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
