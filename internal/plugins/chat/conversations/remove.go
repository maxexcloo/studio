package conversations

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Remove deletes a queued message, or a user message with its reply or a reply alone unless a reply
// is running, as removeTurn does.
func (s *Service) Remove(ctx context.Context, a accounts.Account, in wire.MessagePath) (plugin.None, error) {
	c, err := s.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return plugin.None{}, err
	}
	id := in.MessageID
	removed := []int64{}
	var shown *int64
	settled := false
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var queued, running bool
		err := tx.QueryRowContext(ctx, `SELECT m.queue<>'',c.status='running' FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
			WHERE c.id=? AND m.id=?`, c.ID, id).Scan(&queued, &running)
		if errors.Is(err, sql.ErrNoRows) {
			return assistant.ErrInput
		}
		if err == nil && !queued && running {
			err = ErrRunning
		}
		if err != nil {
			return err
		}
		if queued {
			_, err = tx.ExecContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=? AND id=?", c.ID, id)
			removed = append(removed, id)
			return err
		}
		var head int64
		if err = tx.QueryRowContext(ctx, "SELECT head FROM chat_conversations WHERE id=?", c.ID).Scan(&head); err != nil {
			return err
		}
		if removed, shown, err = removeTurn(ctx, tx, c.ID, id); err != nil {
			return err
		}
		// The failure goes with the turn that failed, unless the thread now ends at a message still to be answered.
		changed, err := scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='idle',error='' WHERE id=?1 AND status='failed' AND head<>?2
			AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.id=chat_conversations.head AND m.role='user') RETURNING `+fields, c.ID, head))
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		c, settled = changed, err == nil
		return err
	})
	if err != nil {
		return plugin.None{}, err
	}
	s.files.Sweep(ctx)
	MessagesDeleted.Publish(s.Publish, a.ID, wire.DeletedMessages{ConversationID: c.ID, IDs: removed})
	if settled {
		s.Changed(a.ID, c)
	}
	// Another version takes the deleted one's place.
	if shown != nil {
		err = s.showFrom(ctx, a.ID, c.ID, *shown)
	}
	return plugin.None{}, err
}

// removeTurn deletes a user message with its reply, or a reply alone, on the conversation's branch.
// One with other versions goes with everything after it, and the thread shows its newest other
// version. One without keeps later turns, which follow what came before it, while any other replies
// within the deleted part go with it.
// When another version takes its place, shown is the message the thread shows it after.
func removeTurn(ctx context.Context, tx *sql.Tx, conversation string, id int64) (removed []int64, shown *int64, err error) {
	rows, err := tx.QueryContext(ctx, branch+`SELECT id,parent,role FROM chat_messages WHERE id IN branch ORDER BY id`, conversation)
	if err != nil {
		return nil, nil, err
	}
	type node struct {
		id, parent int64
		role       string
	}
	line, err := database.Collect(rows, func(rows *sql.Rows) (node, error) {
		var n node
		return n, rows.Scan(&n.id, &n.parent, &n.role)
	})
	if err != nil {
		return nil, nil, err
	}
	at := slices.IndexFunc(line, func(n node) bool { return n.id == id })
	if at < 0 || line[at].role != "user" && line[at].role != "assistant" {
		return nil, nil, assistant.ErrInput
	}
	from := at
	if line[at].role == "assistant" {
		for from > 0 && line[from-1].role != "user" {
			from--
		}
	}
	to := from + 1
	for to < len(line) && line[to].role != "user" {
		to++
	}
	gone := map[int64]bool{}
	for _, n := range line[from:to] {
		gone[n.id] = true
	}
	rows, err = tx.QueryContext(ctx, `SELECT id FROM chat_messages WHERE conversation_id=? AND queue='' AND parent=? AND role=? AND id<>? ORDER BY id`,
		conversation, line[from].parent, line[from].role, line[from].id)
	if err != nil {
		return nil, nil, err
	}
	versions, err := database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		return id, rows.Scan(&id)
	})
	if err != nil {
		return nil, nil, err
	}
	if len(versions) > 0 {
		to = len(line)
		for _, n := range line[from:] {
			gone[n.id] = true
		}
	}
	// Every other message hanging from the deleted part: a user message starts a later turn, which
	// moves up, and anything else is another reply, which goes with all that follows it.
	rows, err = tx.QueryContext(ctx, `SELECT id,parent,role FROM chat_messages WHERE conversation_id=? AND queue='' ORDER BY id`, conversation)
	if err != nil {
		return nil, nil, err
	}
	all, err := database.Collect(rows, func(rows *sql.Rows) (node, error) {
		var n node
		return n, rows.Scan(&n.id, &n.parent, &n.role)
	})
	if err != nil {
		return nil, nil, err
	}
	moved := []int64{}
	for _, n := range all {
		switch {
		case gone[n.id] || !gone[n.parent]:
		case n.role == "user" && n.parent == line[to-1].id:
			moved = append(moved, n.id)
		default:
			gone[n.id] = true
		}
	}
	up := line[from].parent
	for _, n := range moved {
		if _, err := tx.ExecContext(ctx, "UPDATE chat_messages SET parent=? WHERE id=?", up, n); err != nil {
			return nil, nil, err
		}
	}
	removed = slices.Sorted(maps.Keys(gone))
	for _, n := range removed {
		if _, err := tx.ExecContext(ctx, "DELETE FROM chat_messages WHERE id=?", n); err != nil {
			return nil, nil, err
		}
	}
	switch {
	case len(versions) > 0:
		var head int64
		err = tx.QueryRowContext(ctx, `WITH RECURSIVE below(id) AS (SELECT ?2 UNION ALL SELECT m.id FROM chat_messages m JOIN below b
			ON m.parent=b.id WHERE m.conversation_id=?1 AND m.queue='') SELECT MAX(id) FROM below`, conversation, versions[len(versions)-1]).Scan(&head)
		if err == nil {
			err = setHead(ctx, tx, conversation, head)
		}
		shown = &up
	case to == len(line):
		err = setHead(ctx, tx, conversation, up)
	}
	return removed, shown, err
}
