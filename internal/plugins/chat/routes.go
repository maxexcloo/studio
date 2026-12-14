package chat

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) conversations(w http.ResponseWriter, r *http.Request, a store.Account) {
	if r.Method != http.MethodPost {
		var at int64
		var id string
		if cursor := r.URL.Query().Get("after"); cursor != "" {
			date, token, ok := strings.Cut(cursor, ".")
			n, err := strconv.ParseInt(date, 10, 64)
			if !ok || token == "" || err != nil {
				respond(w, errInput)
				return
			}
			at, id = n, token
		}
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		if len(query) > 200 {
			respond(w, errInput)
			return
		}
		items, err := s.list(r.Context(), a.ID, query, at, id, 101)
		if !respond(w, err) {
			return
		}
		next := ""
		if len(items) > 100 {
			items = items[:100]
			next = strconv.FormatInt(items[99].UpdatedAt, 10) + "." + items[99].ID
		}
		plugin.JSON(w, 200, map[string]any{"items": items, "nextAfter": next})
		return
	}
	c := Conversation{ID: rand.Text(), Title: "New Conversation", Status: "idle", UpdatedAt: time.Now().UnixMilli()}
	var form struct {
		Title string `json:"title,omitempty"`
		Model string `json:"model"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if strings.TrimSpace(form.Title) != "" {
		c.Title = strings.TrimSpace(form.Title)
	}
	if len(c.Title) > 160 {
		respond(w, errInput)
		return
	}
	// A conversation nobody chose a model for answers on the text default.
	model, err := s.writer(r.Context(), a, form.Model)
	if !respond(w, err) {
		return
	}
	if _, err := s.model(r.Context(), a, model); !respond(w, err) {
		return
	}
	form.Model = model
	c.Model = form.Model
	err = s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(r.Context(), `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto)
			VALUES (?,?,?,?,?,?,?,?,1)`, c.ID, a.ID, c.Title, c.Model, c.Status, "", "", c.UpdatedAt)
		return err
	})
	if respond(w, err) {
		s.Publish(a.ID, "conversation.changed", c)
		plugin.JSON(w, 201, c)
	}
}

func (s *service) conversation(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx, id := r.Context(), r.PathValue("id")
	c, err := s.lookup(ctx, a.ID, id)
	if !respond(w, err) {
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		var after int64
		if text := r.URL.Query().Get("after"); text != "" {
			after, err = strconv.ParseInt(text, 10, 64)
			if err != nil || after < 0 {
				respond(w, errInput)
				return
			}
		}
		items, err := s.records(ctx, a.ID, id, after, false)
		if !respond(w, err) {
			return
		}
		var next int64
		if len(items) > 100 {
			items = items[:100]
			next = items[99].ID
		}
		plugin.JSON(w, 200, map[string]any{"conversation": c, "messages": items, "nextAfter": next, "draft": s.draftOf(id)})
	case http.MethodPut:
		var form struct{ Title, Model string }
		if !plugin.Decode(w, r, &form) {
			return
		}
		form.Title = strings.TrimSpace(form.Title)
		if form.Title == "" || len(form.Title) > 160 {
			respond(w, errInput)
			return
		}
		// Renaming keeps a model that has since gone.
		if form.Model != c.Model {
			if _, err := s.model(ctx, a, form.Model); !respond(w, err) {
				return
			}
		}
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title_auto=title_auto AND title=?1,title=?1,model=?2,updated_at=?3
				WHERE account_id=?4 AND id=?5 AND status<>'running' RETURNING `+fields, form.Title, form.Model, time.Now().UnixMilli(), a.ID, id))
			if err == sql.ErrNoRows {
				return errRunning
			}
			return err
		})
		if respond(w, err) {
			s.Publish(a.ID, "conversation.changed", c)
			plugin.JSON(w, 200, c)
		}
	case http.MethodDelete:
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			err := tx.QueryRowContext(ctx, `DELETE FROM chat_conversations WHERE account_id=? AND id=? AND status<>'running'
				RETURNING id`, a.ID, id).Scan(&id)
			if err == sql.ErrNoRows {
				return errRunning
			}
			return err
		})
		if respond(w, err) {
			s.Publish(a.ID, "conversation.deleted", map[string]string{"id": id})
			w.WriteHeader(204)
		}
	}
}

// fork copies a conversation up to and including a message, with the results of any tool calls it
// made, into a new conversation on the same model.
func (s *service) fork(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var form struct {
		MessageID int64 `json:"messageId"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	c, err := s.lookup(ctx, a.ID, r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	const suffix = " (fork)"
	f := Conversation{ID: rand.Text(), Title: radiance.Truncate(c.Title, 160-len(suffix)) + suffix, Model: c.Model, Status: "idle",
		UpdatedAt: time.Now().UnixMilli()}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT turn FROM chat_messages WHERE conversation_id=? AND id=? AND role IN ('user','assistant') AND queue=''`,
			c.ID, form.MessageID).Scan(&f.Turn)
		if errors.Is(err, sql.ErrNoRows) {
			return errInput
		}
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto)
			VALUES (?,?,?,?,?,'',?,?,0)`, f.ID, a.ID, f.Title, f.Model, f.Status, f.Turn, f.UpdatedAt); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO chat_messages(conversation_id,turn,role,content,value)
			SELECT ?1,turn,role,content,value FROM chat_messages WHERE conversation_id=?2 AND queue='' AND id < COALESCE((SELECT MIN(id)
				FROM chat_messages WHERE conversation_id=?2 AND id>?3 AND role<>'tool' AND queue=''),9223372036854775807) ORDER BY id`, f.ID, c.ID, form.MessageID)
		return err
	})
	if respond(w, err) {
		s.Publish(a.ID, "conversation.changed", f)
		plugin.JSON(w, 201, f)
	}
}

// listedTool is a tool as the chat model sees it, with the title people read.
type listedTool struct {
	radiance.ToolDefinition
	Title string `json:"title"`
}

func (s *service) listTools(w http.ResponseWriter, r *http.Request, a store.Account) {
	out := map[string]listedTool{}
	for name, tool := range s.Tools {
		if !allowedTool(name, tool, a, true) {
			continue
		}
		schema, err := assistantSchema(tool, a.Role == store.Administrator)
		if !respond(w, err) {
			return
		}
		out[name] = listedTool{radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}, tool.Title}
	}
	plugin.JSON(w, 200, out)
}

func (s *service) callTool(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := r.PathValue("tool")
	tool, ok := s.Tools[name]
	if !ok {
		respond(w, sql.ErrNoRows)
		return
	}
	// The prompt tools refuse an account without the prompt assistant themselves.
	if tool.MCPOnly || tool.Destructive || !tool.Allowed(a) {
		respond(w, store.ErrForbidden)
		return
	}
	var raw json.RawMessage
	if !plugin.Decode(w, r, &raw) {
		return
	}
	result, err := tool.Call(queue.WithOrigin(r.Context(), store.Origin{Kind: "chat"}, ""), a, raw)
	if images, ok := result.(plugin.Images); ok {
		result = images.Value
	}
	if respond(w, err) {
		plugin.JSON(w, 200, result)
	}
}
