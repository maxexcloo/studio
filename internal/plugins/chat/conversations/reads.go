package conversations

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

var chatRead = events.Of[wire.ConversationRead]("chat.read")

// Reads are the account's conversations as last viewed, by ID; one never viewed has none.
func (s *Service) Reads(ctx context.Context, a accounts.Account, _ plugin.None) (map[string]wire.Read, error) {
	out := map[string]wire.Read{}
	return out, s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT conversation_id,at,message_id FROM chat_reads WHERE account_id=?`, a.ID)
		if err != nil {
			return err
		}
		all, err := database.Collect(rows, func(rows *sql.Rows) (r wire.ConversationRead, err error) {
			return r, rows.Scan(&r.ConversationID, &r.At, &r.Message)
		})
		for _, r := range all {
			out[r.ConversationID] = r.Read
		}
		return err
	})
}

// MarkRead saves how far the account has read a conversation, so its other devices show it as read. One that
// arrives after a later one changes nothing, and tells its device of the later.
func (s *Service) MarkRead(ctx context.Context, a accounts.Account, in wire.ReadForm) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO chat_reads(account_id,conversation_id,at,message_id)
			SELECT account_id,id,?,? FROM chat_conversations WHERE account_id=? AND id=?
			ON CONFLICT DO UPDATE SET at=max(at,excluded.at),message_id=iif(excluded.at<at,message_id,excluded.message_id) RETURNING at,message_id`,
			in.At, in.Message, a.ID, in.ID).Scan(&in.At, &in.Message)
	})
	if err == nil {
		chatRead.Publish(s.Publish, a.ID, wire.ConversationRead{ConversationID: in.ID, Read: in.Read})
	}
	return plugin.None{}, err
}
