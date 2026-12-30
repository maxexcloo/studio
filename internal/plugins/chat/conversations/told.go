package conversations

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/maxexcloo/studio/internal/domains"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/database"
)

// upTo lists, as SQL for a message's ID in ?1, it and the messages before it on its branch, for
// `id IN branch`.
const upTo = `WITH RECURSIVE branch(id) AS (SELECT ?1
	UNION ALL SELECT m.parent FROM chat_messages m JOIN branch b ON m.id=b.id WHERE m.parent<>0) `

// madeAt is the message whose result lists the job that made an item, or the nearest of its parents
// the chat made, and that message's turn; without one, the end of the chat's branch.
func madeAt(ctx context.Context, tx *sql.Tx, account int64, chat string, media int64) (id int64, turn string, err error) {
	err = tx.QueryRowContext(ctx, `WITH RECURSIVE line(id,job,parent,depth) AS (SELECT id,job_id,parent_id,0 FROM media WHERE id=?2 AND account_id=?3
			UNION ALL SELECT m.id,m.job_id,m.parent_id,l.depth+1 FROM media m JOIN line l ON m.id=l.parent WHERE m.account_id=?3 AND l.depth<50)
		SELECT c.id,c.turn FROM line l JOIN jobs j ON j.id=l.job JOIN chat_messages c ON c.conversation_id=?1 AND c.role='tool' AND c.queue=''
			AND EXISTS(SELECT 1 FROM json_tree(iif(json_valid(c.content),c.content,'null')) n
				WHERE n.type='object' AND n.value->>'id' IN (j.id,j.retry_of) AND n.value->>'status' IS NOT NULL)
		ORDER BY l.depth,c.id LIMIT 1`, chat, media, account).Scan(&id, &turn)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT head,turn FROM chat_conversations WHERE id=?`, chat).Scan(&id, &turn)
	}
	return id, turn, err
}

// Led is what led a chat to a result.
type Led struct {
	Title, Instructions string
	// Summary is the chat's own of the messages up to SummaryTo.
	Summary   string
	SummaryTo int64
	// Asked are the person's messages on the way to the result, Reply what made it said and Followed what the
	// person said next.
	Asked, Followed []wire.Message
	Reply           string
}

// LedTo reads what led to made, a result of the chat, and up to next messages after it, or what led to now
// for 0.
func LedTo(ctx context.Context, tx *sql.Tx, account int64, chat string, made int64, next int) (l Led, err error) {
	if err = tx.QueryRowContext(ctx, `SELECT title,instructions,summary,summary_to FROM chat_conversations WHERE account_id=? AND id=?`,
		account, chat).Scan(&l.Title, &l.Instructions, &l.Summary, &l.SummaryTo); err != nil {
		return l, err
	}
	end, turn, err := madeAt(ctx, tx, account, chat, made)
	if err != nil {
		return l, err
	}
	if l.Asked, err = messages(ctx, tx, upTo+"SELECT "+messageFields+` FROM chat_messages WHERE id IN branch AND role='user' ORDER BY id`, end); err != nil {
		return l, err
	}
	// The summary covers this item's part of the chat only where it ends on the way to it.
	if !slices.ContainsFunc(l.Asked, func(m wire.Message) bool { return m.ID == l.SummaryTo }) {
		l.Summary = ""
	}
	if made == 0 {
		return l, nil
	}
	// What the reply said once it had made the item, else the last it said before.
	err = tx.QueryRowContext(ctx, upTo+
		`SELECT content FROM chat_messages WHERE conversation_id=?2 AND queue='' AND role='assistant' AND trim(content)<>''
				 AND (id IN branch OR id>?1 AND turn=?3) ORDER BY id>?1 DESC, abs(id-?1) LIMIT 1`, end, chat, turn).Scan(&l.Reply)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return l, err
	}
	// A result on a version of the chat no longer shown has nothing after it.
	l.Followed, err = messages(ctx, tx, branch+"SELECT "+messageFields+` FROM chat_messages WHERE id IN branch AND ?2 IN branch
				AND id>?2 AND role='user' AND queue='' ORDER BY id LIMIT ?3`, chat, end, next)
	return l, err
}

// Shown reads a chat's title and the messages on the branch it shows.
func Shown(ctx context.Context, tx *sql.Tx, account int64, chat string) (title string, records []wire.Message, err error) {
	if err = tx.QueryRowContext(ctx, `SELECT title FROM chat_conversations WHERE id=? AND account_id=?`, chat, account).Scan(&title); err != nil {
		return "", nil, err
	}
	records, err = messages(ctx, tx, branch+`SELECT `+messageFields+` FROM chat_messages WHERE id IN branch ORDER BY id`, chat)
	return title, records, err
}

// Sent reads those of a chat's sent messages that ids name.
func Sent(ctx context.Context, tx *sql.Tx, account int64, chat string, ids []int64) ([]wire.Message, error) {
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	return messages(ctx, tx, `SELECT `+messageFields+` FROM chat_messages WHERE conversation_id=?1 AND queue=''
		AND id IN (SELECT value FROM json_each(?3)) AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2) ORDER BY id`,
		chat, account, string(list))
}

// Named reads the account's conversations ids name, most recently updated first.
func Named(ctx context.Context, tx *sql.Tx, account int64, ids []string) ([]domains.Conversation, error) {
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,title,instructions FROM chat_conversations
		WHERE account_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC`, account, string(list))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, scanNamed)
}

// Recent reads the account's latest conversations, leaving out any without a message the person sent.
func Recent(ctx context.Context, tx *sql.Tx, account, since int64, limit int) ([]domains.Conversation, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,title,instructions FROM chat_conversations c WHERE account_id=? AND updated_at>=? AND head<>0
		AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.role='user' AND m.queue='' AND trim(m.content)<>'')
		ORDER BY updated_at DESC,id LIMIT ?`, account, since, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, scanNamed)
}

func scanNamed(rows *sql.Rows) (c domains.Conversation, err error) {
	return c, rows.Scan(&c.ID, &c.Title, &c.Instructions)
}

func messages(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]wire.Message, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return scanMessage(rows) })
}
