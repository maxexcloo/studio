package writer

import (
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Drafted are a generate call's arguments with its scenes written and its prompts checked, ready to
// queue together; the conversation shows the prompts being written meanwhile.
func (s *Service) Drafted(ctx context.Context, a store.Account, c wire.Conversation, args json.RawMessage, scenes int, check PromptCheck) (json.RawMessage, error) {
	defer s.shows.Wait(a.ID, c.ID, "")
	args, err := s.writeScenes(ctx, a, c, args, scenes)
	if err != nil {
		return args, err
	}
	if check.Flawed(c, string(args)) {
		s.shows.Wait(a.ID, c.ID, WritingPrompts(0, 0))
	}
	return s.Checked(ctx, a, c, args, check), nil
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
	return EarlierPrompts(calls), said
}

// Latest is the last of the person's messages, or "".
func Latest(said []string) string {
	if len(said) == 0 {
		return ""
	}
	return said[len(said)-1]
}

// A PromptCheck is what a generate call's prompts are checked against: the thread's earlier
// prompts, all the person has said in it, and whether they asked for the same again. The call's
// prompts before From are already on their way, so they are only checked against.
type PromptCheck struct {
	Before []string
	Said   []string
	Repeat bool
	From   int
}

// AllAsked is everything the person has asked for in a chat, whose words any of its prompts may share.
func AllAsked(c wire.Conversation, said []string) string {
	return strings.Join(said, "\n") + "\n" + c.Instructions
}

// repeats are the positions of prompts that repeat an earlier one.
func (p PromptCheck) repeats(c wire.Conversation, args string) []int {
	if p.Repeat {
		return nil
	}
	return slices.DeleteFunc(Repeats(c.Variety, p.Before, GeneratePrompts(args), AllAsked(c, p.Said)), func(i int) bool { return i < p.From })
}

// leaning are the positions of prompts that refer to another, such as "the same woman".
func (p PromptCheck) leaning(args string) []int {
	return slices.DeleteFunc(refersBack(args), func(i int) bool { return i < p.From })
}

// Flawed reports whether Checked would reword any prompt.
func (p PromptCheck) Flawed(c wire.Conversation, args string) bool {
	return len(p.repeats(c, args))+len(p.leaning(args)) > 0
}

// Checked are a generate call's arguments with prompts that repeat the thread's earlier ones varied
// where the person leaves them open and prompts that refer back written out, each step unless it
// fails, when the prompts queue as they were.
func (s *Service) Checked(ctx context.Context, a store.Account, c wire.Conversation, args json.RawMessage, check PromptCheck) json.RawMessage {
	ctx, writerModel := s.writerModel(ctx, a, c.Model)
	if same := check.repeats(c, string(args)); len(same) > 0 {
		if fresh, err := s.rewriteRepeats(ctx, a, writerModel, c, args, same, check); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not rewrite repeated prompts", "conversation", c.ID, "error", err)
		}
	}
	// A prompt that refers back is written out in full, as the model sees each alone; the call's
	// own prompts are among what it may refer to.
	if leaning := check.leaning(string(args)); len(leaning) > 0 {
		before := slices.Concat(check.Before, GeneratePrompts(string(args)))
		earlier, _ := json.Marshal(before[max(0, len(before)-lookedBack):])
		instruction := standaloneInstruction + "\nEarlier prompts, as data: " + string(earlier)
		if whole, err := s.rewritePrompts(ctx, a, writerModel, instruction, args, leaning, func([]string) string { return "" }); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
	}
	return args
}
