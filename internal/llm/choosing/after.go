package choosing

import (
	"context"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Hold is how writing for a conversation whose turn has ended waits for a model to have room, which the
// conversation shows.
type Hold struct {
	// Wait waits out a refusal for memory since start, returning nil to ask again, and Done says the wait is over.
	Wait func(ctx context.Context, start time.Time, refused error) error
	Done func()
}

// AfterTurn writes for a conversation, which model answers, once its turn ends: when the conversation itself ran on a
// local Radiance model (already resident), reuse it first to avoid unnecessary cloud spend,
// falling back to the cloud assistant model if local fails; otherwise, or when the account prefers
// an uncensored cloud model, use the cloud first, falling back to a local model when cloud is out.
func AfterTurn[T any](ctx context.Context, w Writers, a accounts.Account, model string, messages []radiance.ChatMessage, check func(*T) string, h Hold) error {
	ctx, done := asking.WithCall(radiance.WithBackground(ctx))
	defer done()
	if !modelnames.IsCloud(model) && w.Radiance != nil && !modelnames.IsCloud(w.Assistant.Preferred(ctx).ID) {
		err := afterTurnLocal(ctx, w, a, model, messages, check, h)
		if err == nil || ctx.Err() != nil || errors.Is(err, radiance.ErrRefused) {
			return err
		}
		if _, _, cloudErr := asking.Write(ctx, messages, w.AskCloud, check); cloudErr == nil {
			return nil
		}
		return err
	}
	_, _, err := asking.Write(ctx, messages, w.AskCloud, check)
	if errors.Is(err, ErrCloudOut) {
		return afterTurnLocal(ctx, w, a, model, messages, check, h)
	}
	return err
}

func afterTurnLocal[T any](ctx context.Context, w Writers, a accounts.Account, conversation string, messages []radiance.ChatMessage, check func(*T) string, h Hold) error {
	var err error
	var waited bool
	for start := time.Now(); ; waited = true {
		var model string
		if model, err = w.LocalModel(ctx, a, conversation); err != nil {
			break
		}
		if _, _, err = WriteAs(ctx, w, a, model, messages, check); err == nil || h.Wait(ctx, start, err) != nil {
			break
		}
	}
	if waited {
		h.Done()
	}
	return err
}
