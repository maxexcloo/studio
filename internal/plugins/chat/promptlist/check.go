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
	// Total is how many prompts the call comes to, where that is known, and Always the words Taste has every
	// prompt include. Same says one person runs through the call, whom its prompts describe alike.
	Total  int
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

// Shared are the prompts whose wording, or shape of opening, a third of the call would have with them, by
// position, with what each shares. Those before keep it, so the first of a batch never wait for the last.
func (p Check) Shared(c wire.Conversation, args string) map[int]Stock {
	out := map[int]Stock{}
	if p.Repeat || c.Variety == "low" {
		return out
	}
	list := Of(args)
	least := leastShared(max(len(list), p.Total)) - 1
	for i := max(p.From, least); i < len(list); i++ {
		asked := AllAsked(c, p.Said) + "\n" + p.Always
		if p.Same {
			asked += "\n" + wording.Common(list[:i+1])
		}
		if phrases, opening := wording.Stock(list[i], list[:i], asked, least); len(phrases) > 0 || opening != "" {
			out[i] = Stock{phrases, opening}
		}
	}
	return out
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
	return len(p.Repeating(c, args))+len(p.Leaning(args))+len(p.Shared(c, args)) > 0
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
