package chat

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// Read is a conversation as its account last viewed it on any device: its update time in
// milliseconds and its last message.
type Read struct {
	At      int64 `json:"at"`
	Message int64 `json:"message"`
}

type conversationRead struct {
	ConversationID string `json:"conversationId"`
	Read
}

var chatRead = events.Of[conversationRead]("chat.read")

// reads are the account's conversations as last viewed, by ID; one never viewed has none.
func (s *service) reads(ctx context.Context, a store.Account, _ plugin.None) (map[string]Read, error) {
	out := map[string]Read{}
	return out, s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT conversation_id,at,message_id FROM chat_reads WHERE account_id=?`, a.ID)
		if err != nil {
			return err
		}
		all, err := store.Collect(rows, func(rows *sql.Rows) (r conversationRead, err error) {
			return r, rows.Scan(&r.ConversationID, &r.At, &r.Message)
		})
		for _, r := range all {
			out[r.ConversationID] = r.Read
		}
		return err
	})
}

type readForm struct {
	conversationPath
	Read
}

// markRead saves how far the account has read a conversation, so its other devices show it as read.
func (s *service) markRead(ctx context.Context, a store.Account, in readForm) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO chat_reads(account_id,conversation_id,at,message_id)
			SELECT account_id,id,?,? FROM chat_conversations WHERE account_id=? AND id=?
			ON CONFLICT DO UPDATE SET at=excluded.at,message_id=excluded.message_id RETURNING conversation_id`,
			in.At, in.Message, a.ID, in.ID).Scan(&in.ID)
	})
	if err == nil {
		chatRead.Publish(s.Publish, a.ID, conversationRead{in.ID, in.Read})
	}
	return plugin.None{}, err
}
