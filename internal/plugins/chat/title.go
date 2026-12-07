package chat

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// title names a conversation after its first reply with the chat's model, unless someone named it.
func (s *service) title(ctx context.Context, a store.Account, c Conversation, reply string) {
	account := a.ID
	var first string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT m.value->>'$.content' FROM chat_conversations c JOIN chat_messages m ON m.conversation_id = c.id
			WHERE c.id = ? AND c.account_id = ? AND c.title_auto AND m.role = 'user' ORDER BY m.id LIMIT 1`, c.ID, account).Scan(&first)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	if err != nil {
		slog.Warn("Read a chat to title it", "conversation", c.ID, "error", err)
		return
	}
	instruction, err := library.Instruction(ctx, s.Services, a, "chat-title")
	if err != nil {
		slog.Warn("Title a chat", "conversation", c.ID, "error", err)
		return
	}
	text, err := s.write(ctx, c.Model, instruction, "User: "+menuText(first, 2000)+"\nAssistant: "+menuText(radiance.WithoutThinking(reply), 2000))
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	line = strings.Trim(strings.TrimSpace(line), `"'*#.`)
	if err != nil || line == "" || len(line) > 160 {
		slog.Warn("Title a chat", "conversation", c.ID, "error", err)
		return
	}
	var titled Conversation
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		titled, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title = ?, title_auto = 0
			WHERE id = ? AND account_id = ? AND title_auto RETURNING `+fields, line, c.ID, account))
		return err
	})
	if err == nil {
		s.Publish(account, "conversation.changed", titled)
	} else if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Save a chat's title", "conversation", c.ID, "error", err)
	}
}
