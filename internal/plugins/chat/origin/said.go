package origin

import (
	"context"
	"database/sql"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store"
)

// Thread reads a chat's title and the messages on the branch it shows, for domains.Chats.
func (*Service) Thread(ctx context.Context, tx *sql.Tx, account int64, chat string) (title string, messages []domains.ThreadMessage, err error) {
	if err = tx.QueryRowContext(ctx, `SELECT title FROM chat_conversations WHERE id=? AND account_id=?`, chat, account).Scan(&title); err != nil {
		return "", nil, err
	}
	rows, err := tx.QueryContext(ctx, conversations.Branch+`SELECT `+conversations.MessageFields+` FROM chat_messages WHERE id IN branch ORDER BY id`, chat)
	if err != nil {
		return "", nil, err
	}
	records, err := store.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return conversations.ScanMessage(rows) })
	if err != nil {
		return "", nil, err
	}
	making := map[string]bool{}
	for _, m := range records {
		message := domains.ThreadMessage{ID: m.ID, Media: m.Images}
		for _, call := range m.Calls {
			making[call.ID] = makes[call.Function.Name]
		}
		if m.Role == "tool" && making[m.ToolCallID] {
			if message.Media, err = madeBy(ctx, tx, account, m.Content); err != nil {
				return "", nil, err
			}
		}
		messages = append(messages, message)
	}
	return title, messages, nil
}

// makes are the tools whose jobs' results the thread shows as what the reply made. Others list jobs
// from elsewhere, such as Activity.
var makes = map[string]bool{"animate": true, "edit": true, "generate": true, "more_like_this": true, "reuse": true, "upscale": true}

// inlineMedia is one of Studio's own images in a reply's Markdown, which needs a sign-in to load.
var inlineMedia = regexp.MustCompile(`!\[([^\]]*)\]\(/api/media/[^)]*\)`)

// Said reads what a chat's messages show the person, for domains.Chats: never reasoning, arguments
// but a question's, results as the model reads them or attached files.
func (*Service) Said(ctx context.Context, tx *sql.Tx, account int64, chat string, messages []domains.ThreadMessage) ([]domains.Said, error) {
	ids, media := make([]int64, len(messages)), map[int64][]int64{}
	for i, m := range messages {
		ids[i], media[m.ID] = m.ID, m.Media
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT `+conversations.MessageFields+` FROM chat_messages WHERE conversation_id=?1 AND queue=''
		AND id IN (SELECT value FROM json_each(?3)) AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2) ORDER BY id`,
		chat, account, string(list))
	if err != nil {
		return nil, err
	}
	records, err := store.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return conversations.ScanMessage(rows) })
	if err != nil {
		return nil, err
	}
	out := []domains.Said{}
	for _, m := range records {
		switch m.Role {
		case "user":
			out = append(out, domains.Said{Role: m.Role, Text: m.Content, Media: media[m.ID]})
		case "assistant":
			// A question shows under the reply's text, as the next message answers it.
			text := m.Content
			for _, call := range m.Calls {
				var args struct{ Question string }
				if call.Function.Name == calls.AskTool && json.Unmarshal([]byte(call.Function.Arguments), &args) == nil {
					text += "\n\n" + args.Question
				}
			}
			out = append(out, domains.Said{Role: m.Role, Text: inlineMedia.ReplaceAllString(text, "$1")})
		case "tool":
			// messages may name a result without the reply that asked for it.
			if len(out) == 0 || out[len(out)-1].Role != "assistant" {
				out = append(out, domains.Said{Role: "assistant"})
			}
			last := &out[len(out)-1]
			last.Media = append(last.Media, media[m.ID]...)
		}
	}
	shown := out[:0]
	for _, m := range out {
		if m.Text = strings.TrimSpace(m.Text); m.Text != "" || len(m.Media) > 0 {
			shown = append(shown, m)
		}
	}
	return shown, nil
}

// madeBy reads the items made by the jobs a tool result lists, or by the runs that retried them.
func madeBy(ctx context.Context, tx *sql.Tx, account int64, result string) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `WITH asked(id) AS (SELECT n.value->>'id' FROM json_tree(iif(json_valid(?2),?2,'null')) n
			WHERE n.type='object' AND n.value->>'id' IS NOT NULL AND n.value->>'status' IS NOT NULL)
		SELECT id FROM media WHERE account_id=?1 AND job_id IN (SELECT id FROM jobs WHERE account_id=?1
			AND (id IN asked OR retry_of IN asked)) ORDER BY id`, account, result)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

// Conversations reads the account's chats ids name for domains.Chats, most recently updated first.
func (*Service) Conversations(ctx context.Context, tx *sql.Tx, account int64, ids []string) ([]domains.Conversation, error) {
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,title,instructions FROM chat_conversations
		WHERE account_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC`, account, string(list))
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, scanNamed)
}

// RecentConversations reads the account's latest chats for domains.Chats, leaving out any without a
// message the person sent.
func (*Service) RecentConversations(ctx context.Context, tx *sql.Tx, account, since int64, limit int) ([]domains.Conversation, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,title,instructions FROM chat_conversations c WHERE account_id=? AND updated_at>=? AND head<>0
		AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.role='user' AND m.queue='' AND trim(m.content)<>'')
		ORDER BY updated_at DESC,id LIMIT ?`, account, since, limit)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, scanNamed)
}

func scanNamed(rows *sql.Rows) (c domains.Conversation, err error) {
	return c, rows.Scan(&c.ID, &c.Title, &c.Instructions)
}
