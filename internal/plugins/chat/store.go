package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type Conversation struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Model     string `json:"model"`
	Status    string `json:"status"`
	Error     string `json:"error,omitempty"`
	Turn      string `json:"turn,omitempty"`
	UpdatedAt int64  `json:"updatedAt"`
	// ContextFrom is the oldest message the last turn sent its model; any before it fell outside.
	ContextFrom int64 `json:"contextFrom,omitempty"`
}

type Message struct {
	ID   int64  `json:"id"`
	Turn string `json:"turn"`
	radiance.ChatMessage
	// Images are the media IDs of the images a user message carries.
	Images []int64 `json:"images,omitempty"`
	Stats  *Stats  `json:"stats,omitempty"`
	// Queue is "next" for a message waiting for the running turn to end and "steer" for one waiting
	// for its next step; it is empty once the message is sent.
	Queue string `json:"queue,omitempty"`
	// Generation is what a queued message's turn may generate, and on which models.
	Generation generation `json:"-"`
}

// generation is whether a turn may generate and the image and video models the person picked for
// it, which Studio applies to its tool calls; empty, a kind runs on the account's default.
type generation struct {
	Allowed      bool
	Image, Video string
}

// Stats is how an assistant message was written: its model, its length in tokens (as the server
// counted them, else its streamed pieces) and, in milliseconds, how long until its first token
// and in all.
type Stats struct {
	Model        string `json:"model"`
	OutputTokens int    `json:"outputTokens"`
	FirstTokenMS int64  `json:"firstTokenMs,omitempty"`
	DurationMS   int64  `json:"durationMs"`
}

const fields = "id,title,model,status,error,turn,updated_at,context_from"

func scan(row interface{ Scan(...any) error }) (Conversation, error) {
	var c Conversation
	err := row.Scan(&c.ID, &c.Title, &c.Model, &c.Status, &c.Error, &c.Turn, &c.UpdatedAt, &c.ContextFrom)
	return c, err
}

func (s *service) lookup(ctx context.Context, account int64, id string) (Conversation, error) {
	var c Conversation
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE account_id=? AND id=?", account, id))
		return err
	})
	return c, err
}

// list reads the account's conversations, newest change first, after a cursor; with a query, only
// those whose title or a person's message or reply contains it, ignoring case.
func (s *service) list(ctx context.Context, account int64, query string, afterTime int64, afterID string, limit int) ([]Conversation, error) {
	out := []Conversation{}
	pattern := "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(query) + "%"
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+fields+` FROM chat_conversations c WHERE account_id=?1 AND (?2='' OR (updated_at,id)<(?3,?2))
			AND (?4='' OR title LIKE ?5 ESCAPE '\' OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id
				AND m.role IN ('user','assistant') AND m.content LIKE ?5 ESCAPE '\'))
			ORDER BY updated_at DESC,id DESC LIMIT ?6`, account, afterID, afterTime, query, pattern, limit)
		if err != nil {
			return err
		}
		out, err = store.Collect(rows, func(rows *sql.Rows) (Conversation, error) { return scan(rows) })
		return err
	})
	return out, err
}

// messageFields are a message's columns as scanMessage reads them.
const messageFields = "id,turn,content,json_set(value,'$.role',role),queue"

func scanMessage(row interface{ Scan(...any) error }) (Message, error) {
	var m Message
	var raw string
	if err := row.Scan(&m.ID, &m.Turn, &m.Content, &raw, &m.Queue); err != nil {
		return m, err
	}
	return m, json.Unmarshal([]byte(raw), &m)
}

// records reads a conversation's messages after an ID, queued ones included; for history, the sent
// messages from its twelfth-last user message on.
func (s *service) records(ctx context.Context, account int64, id string, after int64, history bool) ([]Message, error) {
	out := []Message{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		query := "SELECT " + messageFields + ` FROM chat_messages WHERE conversation_id=(SELECT id FROM chat_conversations
			WHERE account_id=? AND id=?) AND id > ? ORDER BY id LIMIT 101`
		args := []any{account, id, after}
		if history {
			query = "SELECT " + messageFields + ` FROM chat_messages WHERE conversation_id=(SELECT id FROM chat_conversations
				WHERE account_id=? AND id=?) AND queue='' AND id >= COALESCE((SELECT id FROM chat_messages
				WHERE conversation_id=? AND role='user' AND queue='' ORDER BY id DESC LIMIT 1 OFFSET 11),0) ORDER BY id`
			args = []any{account, id, id}
		}
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return err
		}
		out, err = store.Collect(rows, func(rows *sql.Rows) (Message, error) { return scanMessage(rows) })
		return err
	})
	return out, err
}

func appendMessages(ctx context.Context, tx *sql.Tx, c Conversation, items ...Message) ([]Message, error) {
	out := make([]Message, 0, len(items))
	for _, m := range items {
		rest := m.ChatMessage
		rest.Content = ""
		data, err := json.Marshal(struct {
			radiance.ChatMessage
			Images []int64 `json:"images,omitempty"`
			Stats  *Stats  `json:"stats,omitempty"`
		}{rest, m.Images, m.Stats})
		if err != nil {
			return nil, err
		}
		m.Turn = c.Turn
		err = tx.QueryRowContext(ctx, `INSERT INTO chat_messages(conversation_id,turn,role,content,value,queue,allow_generation,image_model,video_model)
			VALUES (?,?,?,?,json_remove(?,'$.role'),?,?,?,?) RETURNING id`, c.ID, c.Turn, m.Role, m.Content, string(data), m.Queue,
			m.Generation.Allowed, m.Generation.Image, m.Generation.Video).Scan(&m.ID)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, nil
}

func (s *service) initial(ctx context.Context) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET status='failed',error='Studio restarted during this reply', updated_at=?
			WHERE status='running'`, time.Now().UnixMilli())
		return err
	})
}
