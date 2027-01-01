package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Drafted are a generate call's arguments with its prompts checked, ready to queue together; the
// conversation shows any being written again meanwhile.
func (s *Service) Drafted(ctx context.Context, a accounts.Account, c wire.Conversation, args json.RawMessage, check promptlist.Check) json.RawMessage {
	defer s.shows.Wait(a.ID, c.ID, "")
	if check.Flawed(c, string(args)) {
		s.shows.Wait(a.ID, c.ID, WritingPrompts(0, 0))
	}
	return s.Checked(ctx, a, c, args, check)
}

// Checked are a generate call's arguments with prompts that repeat the thread's earlier ones varied
// where the person leaves them open and prompts that refer back written out, each step unless it
// fails, when the prompts queue as they were and their Prompt History says so.
func (s *Service) Checked(ctx context.Context, a accounts.Account, c wire.Conversation, args json.RawMessage, check promptlist.Check) json.RawMessage {
	ctx, writerModel := s.writerModel(ctx, a, c.Model)
	list := promptlist.Of(string(args))
	if same := check.Repeating(c, string(args)); len(same) > 0 {
		if fresh, err := s.rewriteRepeats(ctx, a, writerModel, c, args, same, check); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not rewrite repeated prompts", "conversation", c.ID, "error", err)
		}
		list = unchanged(ctx, list, args, same, notVaried)
	}
	// A prompt that refers back is written out in full, as the model sees each alone; the call's
	// own prompts are among what it may refer to.
	if leaning := check.Leaning(string(args)); len(leaning) > 0 {
		again := rewriting.Leaning(slices.Concat(check.Before, promptlist.Of(string(args))))
		if whole, err := s.rewritePrompts(ctx, a, writerModel, again, wasLeaning, args, leaning); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
		unchanged(ctx, list, args, leaning, notWhole)
	}
	return args
}

// Why a prompt queued as it was, as Prompt History says it.
const (
	notVaried = "Not varied, though it repeats an earlier prompt, as it couldn't be rewritten"
	notWhole  = "Not written out in full, though it refers to another prompt, as it couldn't be rewritten"
	notOwn    = "Not reworded, though it says what others of its batch do, as it couldn't be rewritten"
)

// Why a prompt was written again, as Prompt History says it beside the new words.
const (
	wasRepeat  = "It repeated an earlier prompt"
	wasLeaning = "It referred to another prompt"
)

// unchanged records why on the prompts at positions that args still has as list did, and returns those of args.
func unchanged(ctx context.Context, list []string, args json.RawMessage, positions []int, why string) []string {
	now := promptlist.Of(string(args))
	for _, i := range positions {
		if now[i] == list[i] {
			skipped(ctx, now[i], why)
		}
	}
	return now
}

// WritingPrompts says a generate call's prompts are being written, with how many are done, of total
// where that is known.
func WritingPrompts(done, total int) string {
	switch {
	case total > 1:
		return fmt.Sprintf("Writing prompts · %d of %d", done, total)
	case done > 0 && total == 0:
		return fmt.Sprintf("Writing prompts · %d done", done)
	}
	return "Writing prompts"
}
