package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) conversations(w http.ResponseWriter, r *http.Request, a store.Account) {
	if r.Method != http.MethodPost {
		l := listing{
			Query:  strings.TrimSpace(r.URL.Query().Get("q")),
			Sort:   r.URL.Query().Get("sort"),
			Media:  r.URL.Query().Get("media") == "true",
			Pinned: r.URL.Query().Get("pinned") == "true",
			Model:  r.URL.Query().Get("model"),
		}
		if _, ok := listOrders[l.Sort]; len(l.Query) > 200 || !ok {
			respond(w, errInput)
			return
		}
		after := r.URL.Query().Get("after")
		items := []Conversation{}
		next := ""
		// The first page starts with every pinned conversation; the cursor pages the rest.
		if after == "" {
			pinned, _, err := s.list(r.Context(), a.ID, true, l, "", 1000)
			if !respond(w, err) {
				return
			}
			items = pinned
		}
		if !l.Pinned {
			rest, more, err := s.list(r.Context(), a.ID, false, l, after, 100)
			if !respond(w, err) {
				return
			}
			items, next = append(items, rest...), more
		}
		s.mu.Lock()
		for i := range items {
			items[i].Waiting = s.waiting[items[i].ID]
		}
		s.mu.Unlock()
		resp := struct {
			Items     []Conversation      `json:"items"`
			NextAfter string              `json:"nextAfter"`
			Facets    *ConversationFacets `json:"facets,omitempty"`
		}{Items: items, NextAfter: next}
		if after == "" {
			f, err := s.conversationFacets(r.Context(), a.ID)
			if !respond(w, err) {
				return
			}
			resp.Facets = &f
		}
		plugin.JSON(w, 200, resp)
		return
	}
	c := Conversation{ID: rand.Text(), Title: "New Conversation", Status: "idle", UpdatedAt: time.Now().UnixMilli()}
	var form struct {
		Title string `json:"title,omitempty"`
		Model string `json:"model"`
		// Instructions start as the account's Chat Instructions unless given.
		Instructions *string `json:"instructions,omitempty"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.Instructions == nil {
		prefs, err := s.Store.Preferences(r.Context(), a.ID)
		if !respond(w, err) {
			return
		}
		form.Instructions = cmp.Or(prefs.ChatInstructions, new(string))
	}
	c.Instructions = strings.TrimSpace(*form.Instructions)
	if len(c.Instructions) > store.MaxChatInstructions {
		respond(w, errInput)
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
		_, err := tx.ExecContext(r.Context(), `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto,instructions)
			VALUES (?,?,?,?,?,?,?,?,1,?)`, c.ID, a.ID, c.Title, c.Model, c.Status, "", "", c.UpdatedAt, c.Instructions)
		return err
	})
	if respond(w, err) {
		s.changed(a.ID, c)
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
		err = s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT draft FROM chat_conversations WHERE id=?`, id).Scan(&c.Unsent)
		})
		if !respond(w, err) {
			return
		}
		s.mu.Lock()
		c.Waiting = s.waiting[id]
		s.mu.Unlock()
		plugin.JSON(w, 200, map[string]any{"conversation": c, "messages": items, "nextAfter": next, "draft": s.draftOf(id)})
	case http.MethodPut:
		// Each field left out is kept. Renaming or changing the model moves the conversation up the
		// list and waits for its turn to end; the other settings change in place.
		var form struct {
			Title        *string `json:"title,omitempty"`
			Model        *string `json:"model,omitempty"`
			Instructions *string `json:"instructions,omitempty"`
			Thinking     *string `json:"thinking,omitempty"`
			Variety      *string `json:"variety,omitempty"`
			Pinned       *bool   `json:"pinned,omitempty"`
			// Servers replaces the outside MCP servers the chat may call; an empty list drops them all.
			Servers *[]string `json:"servers,omitempty"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		moves := form.Title != nil || form.Model != nil
		if form.Title != nil {
			*form.Title = strings.TrimSpace(*form.Title)
		}
		if form.Instructions != nil {
			*form.Instructions = strings.TrimSpace(*form.Instructions)
		}
		if form.Title != nil && (*form.Title == "" || len(*form.Title) > 160) ||
			form.Instructions != nil && len(*form.Instructions) > store.MaxChatInstructions ||
			form.Thinking != nil && !slices.Contains([]string{"", "off", "low", "medium", "high"}, *form.Thinking) ||
			form.Variety != nil && !slices.Contains([]string{"", "low", "high"}, *form.Variety) ||
			form.Servers != nil && len(*form.Servers) > maxServers {
			respond(w, errInput)
			return
		}
		// Renaming keeps a model that has since gone.
		if form.Model != nil && *form.Model != c.Model {
			if _, err := s.model(ctx, a, *form.Model); !respond(w, err) {
				return
			}
		}
		var servers *string
		if form.Servers != nil {
			raw, _ := json.Marshal(append([]string{}, *form.Servers...))
			servers = new(string(raw))
		}
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title_auto=title_auto AND title=coalesce(?1,title),
				title=coalesce(?1,title),model=coalesce(?2,model),updated_at=CASE WHEN ?8 THEN ?3 ELSE updated_at END,
				instructions=coalesce(?6,instructions),thinking=coalesce(?7,thinking),pinned=coalesce(?9,pinned),variety=coalesce(?10,variety),
				servers=coalesce(?11,servers)
				WHERE account_id=?4 AND id=?5 AND (NOT ?8 OR status<>'running') RETURNING `+fields,
				form.Title, form.Model, time.Now().UnixMilli(), a.ID, id, form.Instructions, form.Thinking, moves, form.Pinned, form.Variety, servers))
			if err == sql.ErrNoRows {
				return errRunning
			}
			if err != nil || form.Title == nil {
				return err
			}
			return retitle(ctx, tx, a.ID, id, c.Title)
		})
		if respond(w, err) {
			plugin.JSON(w, 200, s.changed(a.ID, c))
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

// version shows another version of a message: the thread follows it to its newest reply.
func (s *service) version(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	id, ok := plugin.PathID(w, r, "messageId", "message")
	if !ok {
		return
	}
	c, err := s.lookup(ctx, a.ID, r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	var parent int64
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var head sql.NullInt64
		err := tx.QueryRowContext(ctx, `WITH RECURSIVE below(id) AS (SELECT id FROM chat_messages WHERE conversation_id=?1 AND id=?2 AND queue=''
				AND role IN ('user','assistant') AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND status<>'running')
			UNION ALL SELECT m.id FROM chat_messages m JOIN below b ON m.parent=b.id WHERE m.conversation_id=?1 AND m.queue='')
			SELECT MAX(id),COALESCE((SELECT parent FROM chat_messages WHERE id=?2),0) FROM below`, c.ID, id).Scan(&head, &parent)
		if err == nil && !head.Valid {
			err = errInput
			if c.Status == "running" {
				err = errRunning
			}
		}
		if err == nil {
			err = setHead(ctx, tx, c.ID, head.Int64)
		}
		return err
	})
	if !respond(w, err) {
		return
	}
	if respond(w, s.showFrom(ctx, a.ID, c.ID, parent)) {
		plugin.JSON(w, 200, c)
	}
}

// showFrom tells the thread to drop what followed a message and take the branch on show from there,
// as an edit does.
func (s *service) showFrom(ctx context.Context, account int64, conversation string, after int64) error {
	items, err := s.records(ctx, account, conversation, after, false)
	if err != nil {
		return err
	}
	s.Publish(account, "messages.removed", map[string]any{"conversationId": conversation, "after": after})
	for _, m := range items {
		if m.Queue == "" {
			s.Publish(account, "message", map[string]any{"conversationId": conversation, "message": m})
		}
	}
	return nil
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
		UpdatedAt: time.Now().UnixMilli(), Instructions: c.Instructions, Thinking: c.Thinking, Variety: c.Variety, Servers: c.Servers}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, branch+`SELECT turn FROM chat_messages WHERE id=?2 AND id IN branch AND role IN ('user','assistant')`,
			c.ID, form.MessageID).Scan(&f.Turn)
		if errors.Is(err, sql.ErrNoRows) {
			return errInput
		}
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto,instructions,thinking,variety,servers)
			SELECT ?,?,?,?,?,'',?,?,0,?,?,?,servers FROM chat_conversations WHERE id=?`, f.ID, a.ID, f.Title, f.Model, f.Status, f.Turn, f.UpdatedAt, f.Instructions, f.Thinking, f.Variety, c.ID); err != nil {
			return err
		}
		// The fork copies the branch the thread shows, as one branch.
		rows, err := tx.QueryContext(ctx, branch+`SELECT turn,role,content,value FROM chat_messages WHERE id IN branch AND id < COALESCE((SELECT MIN(id)
			FROM chat_messages WHERE id IN branch AND id>?2 AND role<>'tool'),9223372036854775807) ORDER BY id`, c.ID, form.MessageID)
		if err != nil {
			return err
		}
		type copied struct{ turn, role, content, value string }
		items, err := store.Collect(rows, func(rows *sql.Rows) (copied, error) {
			var m copied
			return m, rows.Scan(&m.turn, &m.role, &m.content, &m.value)
		})
		var parent int64
		for _, m := range items {
			if err != nil {
				break
			}
			err = tx.QueryRowContext(ctx, `INSERT INTO chat_messages(conversation_id,turn,role,content,value,parent) VALUES (?,?,?,?,?,?) RETURNING id`,
				f.ID, m.turn, m.role, m.content, m.value, parent).Scan(&parent)
		}
		if err == nil {
			err = setHead(ctx, tx, f.ID, parent)
		}
		return err
	})
	if respond(w, err) {
		s.changed(a.ID, f)
		plugin.JSON(w, 201, f)
	}
}

// listedTool is a tool as the chat model sees it, with the title people read and whether a person
// may run its calls again.
type listedTool struct {
	radiance.ToolDefinition
	Title string `json:"title"`
	Rerun bool   `json:"rerun,omitempty"`
}

func (s *service) listTools(w http.ResponseWriter, r *http.Request, a store.Account) {
	out := map[string]listedTool{}
	for name, tool := range s.Tools {
		if !allowedTool(name, tool, a) {
			continue
		}
		schema := tool.Schema(a.Role == store.Administrator)
		out[name] = listedTool{radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}, tool.Title, rerunnable[name]}
	}
	plugin.JSON(w, 200, out)
}

// setUnsent saves the message the person is writing in a conversation, so another device opens
// the chat with it.
func (s *service) setUnsent(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form struct {
		Unsent string `json:"unsent"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if len(form.Unsent) > store.MaxChatDraft {
		respond(w, errInput)
		return
	}
	if respond(w, s.saveUnsent(r.Context(), a.ID, r.PathValue("id"), form.Unsent)) {
		w.WriteHeader(204)
	}
}

func (s *service) saveUnsent(ctx context.Context, account int64, id, text string) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE chat_conversations SET draft=? WHERE account_id=? AND id=? RETURNING id`, text, account, id).Scan(&id)
	})
}
