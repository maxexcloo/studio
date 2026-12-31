package writer

import (
	"context"
	"encoding/json"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Drafted are a generate call's arguments with its scenes written and its prompts checked, ready to
// queue together; the conversation shows the prompts being written meanwhile.
func (s *Service) Drafted(ctx context.Context, a accounts.Account, c wire.Conversation, args json.RawMessage, scenes int, check promptlist.Check) (json.RawMessage, error) {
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

// Checked are a generate call's arguments with prompts that repeat the thread's earlier ones varied
// where the person leaves them open, prompts that refer back written out and prompts that say what the rest of
// the call says in words of their own, each step unless it fails, when the prompts queue as they were.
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
		if whole, err := s.rewritePrompts(ctx, a, writerModel, instruction, args, leaning, func([]string) string { return "" }); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
	}
	if shared := check.Shared(c, string(args)); len(shared) > 0 {
		if own, err := s.rewriteShared(ctx, a, writerModel, c, args, shared, check); err == nil {
			args = own
		} else if ctx.Err() == nil {
			slog.Warn("Chat could not write again prompts that share their wording", "conversation", c.ID, "error", err)
		}
	}
	return args
}
