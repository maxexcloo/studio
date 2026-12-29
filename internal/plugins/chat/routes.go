package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// handle serves a call as a route, answering Chat's own errors.
func handle[In, Out any](status int, call plugin.Call[In, Out]) plugin.Handler {
	return plugin.HandleStatus(status, func(ctx context.Context, a store.Account, in In) (Out, error) {
		out, err := call(ctx, a, in)
		return out, answer(err)
	})
}

// conversationPath is a route's conversation.
type conversationPath struct {
	ID string `json:"-" path:"id"`
}

// messagePath is a route's conversation and message.
type messagePath struct {
	conversationPath
	MessageID int64 `json:"-" path:"messageId" label:"message"`
}

type conversationQuery struct {
	Query  string `json:"-" query:"q"`
	Sort   string `json:"-" query:"sort"`
	Media  string `json:"-" query:"media"`
	Pinned string `json:"-" query:"pinned"`
	Model  string `json:"-" query:"model"`
	After  string `json:"-" query:"after"`
}

type conversationPage struct {
	Items     []Conversation      `json:"items"`
	NextAfter string              `json:"nextAfter"`
	Facets    *ConversationFacets `json:"facets,omitempty"`
}

func (s *service) listConversations(ctx context.Context, a store.Account, in conversationQuery) (conversationPage, error) {
	l := listing{Query: strings.TrimSpace(in.Query), Sort: in.Sort, Media: in.Media == "true", Pinned: in.Pinned == "true", Model: in.Model}
	page := conversationPage{Items: []Conversation{}}
	if _, ok := listOrders[l.Sort]; len(l.Query) > 200 || !ok {
		return page, assistant.ErrInput
	}
	if indexed(l.Query) {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
			l.found, err = find(ctx, tx, a.ID, l.Query)
			return err
		}); err != nil {
			return page, err
		}
	}
	// The first page starts with every pinned conversation; the cursor pages the rest.
	if in.After == "" {
		pinned, _, err := s.list(ctx, a.ID, true, l, "", 1000)
		if err != nil {
			return page, err
		}
		page.Items = pinned
	}
	if !l.Pinned {
		rest, more, err := s.list(ctx, a.ID, false, l, in.After, 100)
		if err != nil {
			return page, err
		}
		page.Items, page.NextAfter = append(page.Items, rest...), more
	}
	s.mu.Lock()
	for i := range page.Items {
		page.Items[i].Waiting = s.waiting[page.Items[i].ID]
	}
	s.mu.Unlock()
	if in.After == "" {
		f, err := s.conversationFacets(ctx, a.ID)
		if err != nil {
			return page, err
		}
		page.Facets = &f
	}
	return page, nil
}

// conversationSettings are what a conversation starts with or changes, each left out staying as it
// is: a new one's as its preset or the account sets it.
type conversationSettings struct {
	Instructions *string `json:"instructions,omitempty"`
	Thinking     *string `json:"thinking,omitempty"`
	Variety      *string `json:"variety,omitempty"`
	// Temperature, TopP and FallbackModel are a preset's. An open conversation's are set only with
	// its model; left out, they are unset with it.
	Temperature   *float64 `json:"temperature,omitempty"`
	TopP          *float64 `json:"topP,omitempty"`
	FallbackModel *string  `json:"fallbackModel,omitempty"`
	// Servers replaces the outside MCP servers the chat may call; an empty list drops them all.
	Servers *[]string `json:"servers,omitempty"`
	// Characters replaces the saved characters the chat keeps; an empty list keeps none.
	Characters *[]int64 `json:"characters,omitempty"`
}

// valid trims the settings and reports whether a conversation can take them.
func (c *conversationSettings) valid() bool {
	if c.Instructions != nil {
		*c.Instructions = strings.TrimSpace(*c.Instructions)
	}
	return (c.Instructions == nil || len(*c.Instructions) <= store.MaxChatInstructions) &&
		(c.Thinking == nil || slices.Contains(store.Thinkings, *c.Thinking)) &&
		(c.Variety == nil || slices.Contains(store.Varieties, *c.Variety)) &&
		(c.Servers == nil || len(*c.Servers) <= maxServers) &&
		(c.Characters == nil || len(*c.Characters) <= queue.MaxReferences) &&
		store.PresetsValid([]store.ChatPreset{{Name: "chat", Temperature: c.Temperature, TopP: c.TopP, FallbackModel: *cmp.Or(c.FallbackModel, new(""))}})
}

// servers is the Servers column's new value, nil to keep the one it has.
func (c *conversationSettings) servers() *string {
	if c.Servers == nil {
		return nil
	}
	raw, _ := json.Marshal(append([]string{}, *c.Servers...))
	return new(string(raw))
}

// openingMessage is the message a new conversation starts with, as sending one takes it.
type openingMessage struct {
	Content  string  `json:"content"`
	Images   []int64 `json:"images,omitempty"`
	Files    []int64 `json:"files,omitempty"`
	TimeZone string  `json:"timeZone,omitempty"`
}

type newConversation struct {
	// ID is one the browser made up, so it can show the chat before Studio answers; left out, Studio
	// makes it.
	ID    string `json:"id,omitempty"`
	Title string `json:"title,omitempty"`
	// Model may be a preset's ID, which sets the whole chat up before the settings given.
	Model string `json:"model"`
	// Instructions start as the preset's, else the account's Chat Instructions, unless given.
	conversationSettings
	// Message is answered at once. One that can't be sent makes no conversation.
	Message *openingMessage `json:"message,omitempty"`
}

// conversationID matches an ID as rand.Text makes them.
var conversationID = regexp.MustCompile(`^[A-Z2-7]{26}$`)

func (s *service) createConversation(ctx context.Context, a store.Account, in newConversation) (Conversation, error) {
	c := Conversation{ID: cmp.Or(in.ID, rand.Text()), Title: "New Conversation", Status: "idle", UpdatedAt: time.Now().UnixMilli()}
	if !conversationID.MatchString(c.ID) || !in.valid() {
		return c, assistant.ErrInput
	}
	if in.Instructions != nil {
		c.Instructions = *in.Instructions
	} else {
		prefs, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return c, err
		}
		c.Instructions = strings.TrimSpace(*cmp.Or(prefs.ChatInstructions, new(string)))
	}
	if strings.TrimSpace(in.Title) != "" {
		c.Title = strings.TrimSpace(in.Title)
	}
	if len(c.Title) > 160 {
		return c, assistant.ErrInput
	}
	var opening Message
	var err error
	if in.Message != nil {
		if opening, err = s.userMessage(ctx, a.ID, in.Message.Content, in.Message.Images, in.Message.Files); err != nil {
			return c, err
		}
		opening.TimeZone = in.Message.TimeZone
	}
	// A conversation nobody chose a model for answers on the text default.
	if c.Model, err = s.TextModel(ctx, a, in.Model); err != nil {
		return c, err
	}
	model, err := s.Model(ctx, a, c.Model)
	if err != nil {
		return c, err
	}
	c.Model = model.ID
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		added, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto,instructions)
			VALUES (?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO NOTHING`, c.ID, a.ID, c.Title, c.Model, c.Status, "", "", c.UpdatedAt, c.Instructions)
		if err != nil {
			return err
		}
		if n, err := added.RowsAffected(); err != nil || n != 1 {
			return cmp.Or(err, errMade)
		}
		if model.Preset != nil {
			if err = setUp(ctx, tx, c.ID, model.Preset.ChatPreset); err != nil {
				return err
			}
		}
		if in.Characters != nil {
			if err = setCharacters(ctx, tx, a.ID, c.ID, *in.Characters); err != nil {
				return err
			}
		}
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET instructions=coalesce(?2,instructions),thinking=coalesce(?3,thinking),
			variety=coalesce(?4,variety),temperature=coalesce(?5,temperature),top_p=coalesce(?6,top_p),fallback_model=coalesce(?7,fallback_model),
			servers=coalesce(?8,servers) WHERE id=?1 RETURNING `+fields,
			c.ID, in.Instructions, in.Thinking, in.Variety, in.Temperature, in.TopP, in.FallbackModel, in.servers()))
		return err
	})
	if err != nil {
		return c, err
	}
	if in.Message == nil {
		return s.changed(a.ID, c), nil
	}
	s.Queue.Attend()
	begun, err := s.begin(ctx, a, c.ID, "", radiance.Loading(ctx), func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
		return nil, []Message{opening}, nil
	})
	if err != nil {
		// No event has told of it yet, so it goes as if never made.
		ctx := context.WithoutCancel(ctx)
		if gone := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "DELETE FROM chat_conversations WHERE id=? AND account_id=? AND head=0", c.ID, a.ID)
			return err
		}); gone != nil {
			slog.Warn("Remove a chat whose first message wasn't sent", "conversation", c.ID, "error", gone)
		}
	}
	return begun, err
}

type threadQuery struct {
	conversationPath
	// After pages from the first message on; Before pages back from the newest, which "0" asks for.
	After  string `json:"-" query:"after"`
	Before string `json:"-" query:"before"`
}

// threadPage is a conversation with up to 100 of its messages, and the reply streaming into it.
type threadPage struct {
	Conversation Conversation `json:"conversation"`
	Messages     []Message    `json:"messages"`
	NextAfter    int64        `json:"nextAfter"`
	// NextBefore pages on to the messages before these, on a page read back from the newest.
	NextBefore int64  `json:"nextBefore,omitempty"`
	Draft      *draft `json:"draft"`
}

// messageCursor is a message's ID from a query, 0 when it is left out.
func messageCursor(raw string) (int64, error) {
	if raw == "" {
		return 0, nil
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < 0 {
		return 0, assistant.ErrInput
	}
	return id, nil
}

func (s *service) openConversation(ctx context.Context, a store.Account, in threadQuery) (threadPage, error) {
	after, afterErr := messageCursor(in.After)
	before, beforeErr := messageCursor(in.Before)
	if err := cmp.Or(afterErr, beforeErr); err != nil || in.After != "" && in.Before != "" {
		return threadPage{}, assistant.ErrInput
	}
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return threadPage{}, err
	}
	page := threadPage{}
	if in.Before != "" {
		page.Messages, page.NextBefore, err = s.recordsBefore(ctx, a.ID, in.ID, before)
	} else if page.Messages, err = s.records(ctx, a.ID, in.ID, after, false); len(page.Messages) > pageSize {
		page.Messages = page.Messages[:pageSize]
		page.NextAfter = page.Messages[pageSize-1].ID
	}
	if err != nil {
		return threadPage{}, err
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT draft FROM chat_conversations WHERE id=?`, in.ID).Scan(&c.Unsent)
	})
	if err != nil {
		return threadPage{}, err
	}
	s.mu.Lock()
	c.Waiting = s.waiting[in.ID]
	s.mu.Unlock()
	page.Conversation, page.Draft = c, s.draftOf(in.ID)
	return page, nil
}

// conversationEdit changes a conversation, keeping each field left out. Renaming or changing the
// model moves the conversation up the list and waits for its turn to end; the other settings change
// in place. A preset's ID as the model sets the chat up as the preset does, before the other fields,
// and a model without them drops the sampling and fallback a preset left.
type conversationEdit struct {
	conversationPath
	Title  *string `json:"title,omitempty"`
	Model  *string `json:"model,omitempty"`
	Pinned *bool   `json:"pinned,omitempty"`
	conversationSettings
}

func (s *service) editConversation(ctx context.Context, a store.Account, in conversationEdit) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	moves := in.Title != nil || in.Model != nil
	if in.Title != nil {
		*in.Title = strings.TrimSpace(*in.Title)
	}
	if !in.valid() || in.Title != nil && (*in.Title == "" || len(*in.Title) > 160) {
		return c, assistant.ErrInput
	}
	// Renaming keeps a model that has since gone.
	var preset *radiance.Preset
	if in.Model != nil && *in.Model != c.Model {
		chosen, err := s.Model(ctx, a, *in.Model)
		if err != nil {
			return c, err
		}
		in.Model, preset = &chosen.ID, chosen.Preset
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if in.Characters != nil {
			if err := setCharacters(ctx, tx, a.ID, in.ID, *in.Characters); err != nil {
				return err
			}
		}
		if preset != nil {
			var running bool
			if err := tx.QueryRowContext(ctx, `SELECT status='running' FROM chat_conversations WHERE account_id=? AND id=?`, a.ID, in.ID).Scan(&running); err != nil {
				return err
			}
			if running {
				return errRunning
			}
			if err := setUp(ctx, tx, in.ID, preset.ChatPreset); err != nil {
				return err
			}
			in.Model = nil
		}
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title_auto=title_auto AND title=coalesce(?1,title),
			title=coalesce(?1,title),model=coalesce(?2,model),
			temperature=CASE WHEN ?2 IS NULL THEN temperature ELSE ?12 END,top_p=CASE WHEN ?2 IS NULL THEN top_p ELSE ?13 END,
			fallback_model=CASE WHEN ?2 IS NULL THEN fallback_model ELSE coalesce(?14,'') END,updated_at=CASE WHEN ?8 THEN ?3 ELSE updated_at END,
			instructions=coalesce(?6,instructions),thinking=coalesce(?7,thinking),pinned=coalesce(?9,pinned),variety=coalesce(?10,variety),
			servers=coalesce(?11,servers)
			WHERE account_id=?4 AND id=?5 AND (NOT ?8 OR status<>'running') RETURNING `+fields,
			in.Title, in.Model, time.Now().UnixMilli(), a.ID, in.ID, in.Instructions, in.Thinking, moves, in.Pinned, in.Variety, in.servers(), in.Temperature, in.TopP, in.FallbackModel))
		if err == sql.ErrNoRows {
			return errRunning
		}
		if err != nil || in.Title == nil {
			return err
		}
		return retitle(ctx, tx, a.ID, in.ID, c.Title)
	})
	if err != nil {
		return c, err
	}
	return s.changed(a.ID, c), nil
}

func (s *service) deleteConversation(ctx context.Context, a store.Account, in conversationPath) (plugin.None, error) {
	if _, err := s.lookup(ctx, a.ID, in.ID); err != nil {
		return plugin.None{}, err
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `DELETE FROM chat_conversations WHERE account_id=? AND id=? AND status<>'running'
			RETURNING id`, a.ID, in.ID).Scan(&in.ID)
		if err == sql.ErrNoRows {
			return errRunning
		}
		return err
	})
	if err == nil {
		s.sweepFiles(ctx)
		plugin.ChatDeleted.Publish(s.Publish, a.ID, store.Removed{ID: in.ID})
	}
	return plugin.None{}, err
}

// version shows another version of a message: the thread follows it to its newest reply.
func (s *service) version(ctx context.Context, a store.Account, in messagePath) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	var parent int64
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var head sql.NullInt64
		err := tx.QueryRowContext(ctx, `WITH RECURSIVE below(id) AS (SELECT id FROM chat_messages WHERE conversation_id=?1 AND id=?2 AND queue=''
				AND role IN ('user','assistant') AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND status<>'running')
			UNION ALL SELECT m.id FROM chat_messages m JOIN below b ON m.parent=b.id WHERE m.conversation_id=?1 AND m.queue='')
			SELECT MAX(id),COALESCE((SELECT parent FROM chat_messages WHERE id=?2),0) FROM below`, c.ID, in.MessageID).Scan(&head, &parent)
		if err == nil && !head.Valid {
			err = assistant.ErrInput
			if c.Status == "running" {
				err = errRunning
			}
		}
		if err == nil {
			err = setHead(ctx, tx, c.ID, head.Int64)
		}
		return err
	})
	if err != nil {
		return c, err
	}
	return c, s.showFrom(ctx, a.ID, c.ID, parent)
}

// showFrom tells the thread to drop what followed a message and take the branch on show from there,
// as an edit does.
func (s *service) showFrom(ctx context.Context, account int64, conversation string, after int64) error {
	items, err := s.records(ctx, account, conversation, after, false)
	if err != nil {
		return err
	}
	messagesRemoved.Publish(s.Publish, account, removedAfter{after, conversation})
	for _, m := range items {
		if m.Queue == "" {
			messageSaved.Publish(s.Publish, account, threadMessage{conversation, m})
		}
	}
	return nil
}

type forkRequest struct {
	conversationPath
	MessageID int64 `json:"messageId"`
}

// fork copies a conversation up to and including a message, with the results of any tool calls it
// made, into a new conversation on the same model.
func (s *service) fork(ctx context.Context, a store.Account, in forkRequest) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	const suffix = " (fork)"
	f := Conversation{ID: rand.Text(), Title: radiance.Truncate(c.Title, 160-len(suffix)) + suffix, Model: c.Model, Status: "idle",
		UpdatedAt: time.Now().UnixMilli(), Instructions: c.Instructions, Thinking: c.Thinking, Variety: c.Variety, Servers: c.Servers, Characters: c.Characters,
		Temperature: c.Temperature, TopP: c.TopP, FallbackModel: c.FallbackModel}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, branch+`SELECT turn FROM chat_messages WHERE id=?2 AND id IN branch AND role IN ('user','assistant')`,
			c.ID, in.MessageID).Scan(&f.Turn)
		if errors.Is(err, sql.ErrNoRows) {
			return assistant.ErrInput
		}
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto,instructions,thinking,variety,servers,temperature,top_p,fallback_model)
			SELECT ?,?,?,?,?,'',?,?,0,?,?,?,servers,temperature,top_p,fallback_model FROM chat_conversations WHERE id=?`, f.ID, a.ID, f.Title, f.Model, f.Status, f.Turn, f.UpdatedAt, f.Instructions, f.Thinking, f.Variety, c.ID); err != nil {
			return err
		}
		if err = setCharacters(ctx, tx, a.ID, f.ID, f.Characters); err != nil {
			return err
		}
		// The fork copies the branch the thread shows, as one branch.
		rows, err := tx.QueryContext(ctx, branch+`SELECT turn,role,content,value FROM chat_messages WHERE id IN branch AND id < COALESCE((SELECT MIN(id)
			FROM chat_messages WHERE id IN branch AND id>?2 AND role<>'tool'),9223372036854775807) ORDER BY id`, c.ID, in.MessageID)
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
	if err != nil {
		return f, err
	}
	s.changed(a.ID, f)
	return f, nil
}

// listedTool is a tool as the chat model sees it, with the title people read and whether a person
// may run its calls again.
type listedTool struct {
	radiance.ToolDefinition
	Title string `json:"title"`
	Rerun bool   `json:"rerun,omitempty"`
}

func (s *service) listTools(_ context.Context, a store.Account, _ plugin.None) (map[string]listedTool, error) {
	out := map[string]listedTool{}
	for name, tool := range s.Tools {
		if !allowedTool(name, tool, a) {
			continue
		}
		schema := tool.Schema(a.Role == store.Administrator)
		out[name] = listedTool{radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}, tool.Title, rerunnable[name]}
	}
	return out, nil
}

type unsentMessage struct {
	conversationPath
	Unsent string `json:"unsent"`
}

// setUnsent saves the message the person is writing in a conversation, so another device opens
// the chat with it.
func (s *service) setUnsent(ctx context.Context, a store.Account, in unsentMessage) (plugin.None, error) {
	if len(in.Unsent) > store.MaxChatDraft {
		return plugin.None{}, assistant.ErrInput
	}
	return plugin.None{}, s.saveUnsent(ctx, a.ID, in.ID, in.Unsent)
}

func (s *service) saveUnsent(ctx context.Context, account int64, id, text string) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE chat_conversations SET draft=? WHERE account_id=? AND id=? RETURNING id`, text, account, id).Scan(&id)
	})
}
