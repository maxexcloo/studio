package chat

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

var titleInstruction = prompts.Lines("Title this conversation in at most six words, in Title Case and Australian English spelling, naming what the user is after.",
	prompts.Data("the supplied text"), prompts.JSON(`{"title": "<the title>"}`))

// title names a conversation after its first reply with the assistant model, unless someone named it.
func (s *service) title(ctx context.Context, a store.Account, c wire.Conversation, reply string) {
	ctx = radiance.WithJob(radiance.WithBackground(ctx), "title")
	ctx = radiance.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	first, err := s.conversations.FirstAsked(ctx, a.ID, c.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	if err != nil {
		slog.Warn("Read a chat to title it", "conversation", c.ID, "error", err)
		return
	}
	if safety.Refused(first) {
		return
	}
	var line string
	check := func(reply *struct{ Title string }) string {
		if line = strings.Trim(assistant.MenuText(reply.Title, 160), `"'*#.`); line == "" {
			return `Your reply had no "title".`
		}
		return ""
	}
	messages := []radiance.ChatMessage{{Role: "system", Content: titleInstruction}, {Role: "user", Content: "User: " + assistant.MenuText(first, 2000) + "\nAssistant: " + assistant.MenuText(reply, 2000)}}
	if err = afterTurn(ctx, s, a, c, messages, check); err != nil {
		slog.Warn("Title a chat", "conversation", c.ID, "error", err)
		return
	}
	titled, err := s.conversations.SetTitle(ctx, a.ID, c.ID, line)
	if err == nil {
		s.conversations.Changed(a.ID, titled)
	} else if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Save a chat's title", "conversation", c.ID, "error", err)
	}
}

// afterTurn writes for a conversation once its turn ends: when the conversation itself ran on a
// local Radiance model (already resident), reuse it first to avoid unnecessary cloud spend,
// falling back to the cloud assistant model if local fails; otherwise, or when the account prefers
// an uncensored cloud model, use the cloud first, falling back to a local model when cloud is out.
func afterTurn[T any](ctx context.Context, s *service, a store.Account, c wire.Conversation, messages []radiance.ChatMessage, check func(*T) string) error {
	ctx, done := radiance.WithCall(radiance.WithBackground(ctx))
	defer done()
	if !radiance.CloudModel(c.Model) && s.Radiance != nil && !radiance.CloudModel(s.Assistant.Preferred(ctx).ID) {
		err := afterTurnLocal(ctx, s, a, c, messages, check)
		if err == nil || ctx.Err() != nil || errors.Is(err, radiance.ErrRefused) {
			return err
		}
		if _, cloudErr := radiance.Write(ctx, messages, s.AskCloud, check); cloudErr == nil {
			return nil
		}
		return err
	}
	_, err := radiance.Write(ctx, messages, s.AskCloud, check)
	if errors.Is(err, assistant.ErrCloudOut) {
		return afterTurnLocal(ctx, s, a, c, messages, check)
	}
	return err
}

func afterTurnLocal[T any](ctx context.Context, s *service, a store.Account, c wire.Conversation, messages []radiance.ChatMessage, check func(*T) string) error {
	var err error
	var waited bool
	for start := time.Now(); ; waited = true {
		var model string
		if model, err = s.LocalModel(ctx, a, c.Model); err != nil {
			break
		}
		if _, err = assistant.WriteAs(ctx, s.Service, a, model, messages, check); err == nil || s.waitForMemory(ctx, a.ID, c, start, err) != nil {
			break
		}
	}
	if waited {
		s.mu.Lock()
		_, active := s.running[c.ID]
		s.mu.Unlock()
		if !active {
			s.conversations.Wait(a.ID, c.ID, "")
		}
	}
	return err
}
