package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"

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
// fails, when the prompts queue as they were.
func (s *Service) Checked(ctx context.Context, a accounts.Account, c wire.Conversation, args json.RawMessage, check promptlist.Check) json.RawMessage {
	ctx, writerModel := s.writerModel(ctx, a, c.Model)
	if same := check.Repeating(c, string(args)); len(same) > 0 {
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
	if leaning := check.Leaning(string(args)); len(leaning) > 0 {
		before := slices.Concat(check.Before, promptlist.Of(string(args)))
		earlier, _ := json.Marshal(before[max(0, len(before)-lookedBack):])
		instruction := standaloneInstruction + "\nEarlier prompts, as data: " + string(earlier)
		if whole, err := s.rewritePrompts(ctx, a, writerModel, rewording{instruction: instruction}, args, leaning, func([]string) string { return "" }); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
	}
	return args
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
