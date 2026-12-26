package chat

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var titleInstruction = prompts.Lines("Title this conversation in at most six words, in Title Case and Australian English spelling, naming what the user is after.",
	prompts.Data("the supplied text"), prompts.JSON(`{"title": "<the title>"}`))

// title names a conversation after its first reply with the assistant model, unless someone named it.
func (s *service) title(ctx context.Context, a store.Account, c Conversation, reply string) {
	ctx = radiance.WithJob(ctx, "title")
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	var first string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT m.content FROM chat_conversations c JOIN chat_messages m ON m.conversation_id = c.id
			WHERE c.id = ? AND c.account_id = ? AND c.title_auto AND m.role = 'user' ORDER BY m.id LIMIT 1`, c.ID, a.ID).Scan(&first)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	if err != nil {
		slog.Warn("Read a chat to title it", "conversation", c.ID, "error", err)
		return
	}
	var line string
	check := func(reply *struct{ Title string }) string {
		if line = strings.Trim(menuText(reply.Title, 160), `"'*#.`); line == "" {
			return `Your reply had no "title".`
		}
		return ""
	}
	messages := []radiance.ChatMessage{{Role: "system", Content: titleInstruction}, {Role: "user", Content: "User: " + menuText(first, 2000) + "\nAssistant: " + menuText(reply, 2000)}}
	if err = afterTurn(ctx, s, a, c, messages, check); err != nil {
		slog.Warn("Title a chat", "conversation", c.ID, "error", err)
		return
	}
	var titled Conversation
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		titled, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title = ?, title_auto = 0
			WHERE id = ? AND account_id = ? AND title_auto RETURNING `+fields, line, c.ID, a.ID))
		if err != nil {
			return err
		}
		return retitle(ctx, tx, a.ID, c.ID, line)
	})
	if err == nil {
		s.changed(a.ID, titled)
	} else if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Save a chat's title", "conversation", c.ID, "error", err)
	}
}

// afterTurn writes for a conversation once its turn ends: with the cloud assistant model first,
// else a resident local one, the chat's own model next. A refusal for memory is waited out as for
// a reply; any other failure is returned.
func afterTurn[T any](ctx context.Context, s *service, a store.Account, c Conversation, messages []radiance.ChatMessage, check func(*T) string) error {
	ctx = radiance.WithBackground(ctx)
	_, err := radiance.Write(ctx, messages, s.askCloud, check)
	var waited bool
	for start := time.Now(); errors.Is(err, errCloudOut); waited = true {
		var model string
		if model, err = s.localModel(ctx, a, c.Model); err != nil {
			break
		}
		if _, err = writeAs(ctx, s, a, model, messages, check); err == nil || s.waitForMemory(ctx, a.ID, c, start, err) != nil {
			break
		}
		err = errCloudOut
	}
	if waited {
		s.mu.Lock()
		_, active := s.running[c.ID]
		s.mu.Unlock()
		if !active {
			s.wait(a.ID, c.ID, "")
		}
	}
	return err
}

// retitle gives a conversation's results and work its new title, which Runs' headings show.
func retitle(ctx context.Context, tx *sql.Tx, account int64, id, title string) error {
	for _, table := range []string{"media", "jobs"} {
		if _, err := tx.ExecContext(ctx, "UPDATE "+table+" SET origin_detail = ? WHERE account_id = ? AND origin = 'chat' AND origin_ref = ?",
			title, account, id); err != nil {
			return err
		}
	}
	return nil
}
