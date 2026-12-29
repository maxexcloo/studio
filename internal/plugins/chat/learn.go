package chat

import (
	"database/sql"
	"fmt"
	"log/slog"

	"github.com/maxexcloo/studio/internal/store"
)

// learn teaches Taste from what the person asked in a turn, once the chat makes pictures or video.
// A message and its edits share the message they follow, so they count as one request.
func (s *service) learn(account int64, c Conversation) {
	if !s.Enabled("taste") || s.Taste == nil {
		return
	}
	type request struct{ source, text string }
	var asked []request
	err := s.Store.Read(s.Context, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(s.Context, `SELECT parent,content FROM chat_messages WHERE conversation_id=?1 AND turn=?2 AND role='user' AND queue=''
			AND EXISTS (SELECT 1 FROM jobs WHERE account_id=?3 AND origin='chat' AND origin_ref=?1) ORDER BY id`, c.ID, c.Turn, account)
		if err != nil {
			return err
		}
		asked, err = store.Collect(rows, func(rows *sql.Rows) (request, error) {
			var parent int64
			var text string
			err := rows.Scan(&parent, &text)
			return request{fmt.Sprintf("chat:%s:%d", c.ID, parent), text}, err
		})
		return err
	})
	if err != nil {
		slog.Warn("Read a chat's requests for Taste", "conversation", c.ID, "error", err)
	}
	for _, r := range asked {
		s.Heard(s.Context, account, r.source, r.text)
	}
}
