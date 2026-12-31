package writer

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/modelnames"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var titleInstruction = prompts.Lines("Title this conversation in at most six words, in Title Case and Australian English spelling, naming what the user is after.",
	prompts.Data("the supplied text"), prompts.JSON(`{"title": "<the title>"}`))

// Title is a title for a conversation, from what the person first asked and the reply to it.
func (s *Service) Title(ctx context.Context, a accounts.Account, c wire.Conversation, first, reply string, h Hold) (line string, err error) {
	ctx = asking.WithJob(radiance.WithBackground(ctx), "title")
	ctx = asking.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	check := func(reply *struct{ Title string }) string {
		if line = strings.Trim(assistant.MenuText(reply.Title, 160), `"'*#.`); line == "" {
			return `Your reply had no "title".`
		}
		return ""
	}
	messages := []radiance.ChatMessage{{Role: "system", Content: titleInstruction}, {Role: "user", Content: "User: " + assistant.MenuText(first, 2000) + "\nAssistant: " + assistant.MenuText(reply, 2000)}}
	err = afterTurn(ctx, s, a, c, messages, check, h)
	return line, err
}

// Hold is how writing for a conversation whose turn has ended waits for a model to have room, which the
// conversation shows.
type Hold struct {
	// Wait waits out a refusal for memory since start, returning nil to ask again, and Done says the wait is over.
	Wait func(ctx context.Context, start time.Time, refused error) error
	Done func()
}

// afterTurn writes for a conversation once its turn ends: when the conversation itself ran on a
// local Radiance model (already resident), reuse it first to avoid unnecessary cloud spend,
// falling back to the cloud assistant model if local fails; otherwise, or when the account prefers
// an uncensored cloud model, use the cloud first, falling back to a local model when cloud is out.
func afterTurn[T any](ctx context.Context, s *Service, a accounts.Account, c wire.Conversation, messages []radiance.ChatMessage, check func(*T) string, h Hold) error {
	ctx, done := asking.WithCall(radiance.WithBackground(ctx))
	defer done()
	if !modelnames.IsCloud(c.Model) && s.Radiance != nil && !modelnames.IsCloud(s.Assistant.Preferred(ctx).ID) {
		err := afterTurnLocal(ctx, s, a, c, messages, check, h)
		if err == nil || ctx.Err() != nil || errors.Is(err, radiance.ErrRefused) {
			return err
		}
		if _, cloudErr := asking.Write(ctx, messages, s.Texts().AskCloud, check); cloudErr == nil {
			return nil
		}
		return err
	}
	_, err := asking.Write(ctx, messages, s.Texts().AskCloud, check)
	if errors.Is(err, choosing.ErrCloudOut) {
		return afterTurnLocal(ctx, s, a, c, messages, check, h)
	}
	return err
}

func afterTurnLocal[T any](ctx context.Context, s *Service, a accounts.Account, c wire.Conversation, messages []radiance.ChatMessage, check func(*T) string, h Hold) error {
	var err error
	var waited bool
	for start := time.Now(); ; waited = true {
		var model string
		if model, err = s.Texts().LocalModel(ctx, a, c.Model); err != nil {
			break
		}
		if _, err = choosing.WriteAs(ctx, s.Texts(), a, model, messages, check); err == nil || h.Wait(ctx, start, err) != nil {
			break
		}
	}
	if waited {
		h.Done()
	}
	return err
}
