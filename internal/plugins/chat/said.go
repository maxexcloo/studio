package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// thread reads a chat's title and the IDs of the messages on the branch it shows, for plugin.Chats.
func thread(ctx context.Context, tx *sql.Tx, account int64, chat string) (title string, messages []int64, err error) {
	if err = tx.QueryRowContext(ctx, `SELECT title FROM chat_conversations WHERE id=? AND account_id=?`, chat, account).Scan(&title); err != nil {
		return "", nil, err
	}
	rows, err := tx.QueryContext(ctx, branch+`SELECT id FROM branch ORDER BY id`, chat)
	if err != nil {
		return "", nil, err
	}
	messages, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
	return title, messages, err
}

// makes are the tools whose jobs' results the thread shows as what the reply made. Others list jobs
// from elsewhere, such as Activity.
var makes = map[string]bool{"animate": true, "edit": true, "generate": true, "more_like_this": true, "reuse": true, "upscale": true}

// inlineMedia is one of Studio's own images in a reply's Markdown, which needs a sign-in to load.
var inlineMedia = regexp.MustCompile(`!\[([^\]]*)\]\(/api/media/[^)]*\)`)

// said reads what a chat's messages show the person, for plugin.Chats: never reasoning, arguments,
// results as the model reads them or attached files.
func said(ctx context.Context, tx *sql.Tx, account int64, chat string, messages []int64) ([]plugin.Said, error) {
	list, err := json.Marshal(messages)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT `+messageFields+` FROM chat_messages WHERE conversation_id=?1 AND queue=''
		AND id IN (SELECT value FROM json_each(?3)) AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2) ORDER BY id`,
		chat, account, string(list))
	if err != nil {
		return nil, err
	}
	records, err := store.Collect(rows, func(rows *sql.Rows) (Message, error) { return scanMessage(rows) })
	if err != nil {
		return nil, err
	}
	out := []plugin.Said{}
	making := map[string]bool{}
	for _, m := range records {
		switch m.Role {
		case "user":
			out = append(out, plugin.Said{Role: m.Role, Text: m.Content, Media: m.Images})
		case "assistant":
			for _, call := range m.Calls {
				making[call.ID] = makes[call.Function.Name]
			}
			out = append(out, plugin.Said{Role: m.Role, Text: inlineMedia.ReplaceAllString(m.Content, "$1")})
		case "tool":
			if !making[m.ToolCallID] || len(out) == 0 {
				continue
			}
			made, err := madeBy(ctx, tx, account, m.Content)
			if err != nil {
				return nil, err
			}
			last := &out[len(out)-1]
			last.Media = append(last.Media, made...)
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
