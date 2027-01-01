package conversations

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/wording"
)

func (s *Service) List(ctx context.Context, a accounts.Account, in wire.ConversationQuery) (wire.ConversationPage, error) {
	l := listing{Query: strings.TrimSpace(in.Query), Sort: in.Sort, Media: in.Media == "true", Pinned: in.Pinned == "true", Model: in.Model}
	page := wire.ConversationPage{Items: []wire.Conversation{}}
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
		pinned, _, err := s.page(ctx, a.ID, true, l, "", 1000)
		if err != nil {
			return page, err
		}
		page.Items = pinned
	}
	if !l.Pinned {
		rest, more, err := s.page(ctx, a.ID, false, l, in.After, 100)
		if err != nil {
			return page, err
		}
		page.Items, page.NextAfter = append(page.Items, rest...), more
	}
	s.offerable(ctx, a.ID, page.Items)
	s.mu.Lock()
	for i := range page.Items {
		page.Items[i].Waiting = s.waiting[page.Items[i].ID]
	}
	s.mu.Unlock()
	if in.After == "" {
		f, err := s.facets(ctx, a.ID)
		if err != nil {
			return page, err
		}
		page.Facets = &f
	}
	return page, nil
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

func (s *Service) Open(ctx context.Context, a accounts.Account, in wire.ThreadQuery) (wire.ThreadPage, error) {
	after, afterErr := messageCursor(in.After)
	before, beforeErr := messageCursor(in.Before)
	if err := cmp.Or(afterErr, beforeErr); err != nil || in.After != "" && in.Before != "" {
		return wire.ThreadPage{}, assistant.ErrInput
	}
	c, err := s.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return wire.ThreadPage{}, err
	}
	page := wire.ThreadPage{}
	if in.Before != "" {
		page.Messages, page.NextBefore, err = s.recordsBefore(ctx, a.ID, in.ID, before)
	} else if page.Messages, err = s.Records(ctx, a.ID, in.ID, after, false); len(page.Messages) > pageSize {
		page.Messages = page.Messages[:pageSize]
		page.NextAfter = page.Messages[pageSize-1].ID
	}
	if err != nil {
		return wire.ThreadPage{}, err
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT draft,summary,summary_to FROM chat_conversations WHERE id=?`, in.ID).Scan(&c.Unsent, &c.Summary, &c.SummaryTo)
	})
	if err != nil {
		return wire.ThreadPage{}, err
	}
	c.Waiting = s.WaitsFor(in.ID)
	c = s.offering(ctx, a.ID, c)
	page.Conversation, page.Draft = c, s.draftOf(in.ID)
	return page, nil
}

func (s *Service) Edit(ctx context.Context, a accounts.Account, in wire.ConversationEdit) (wire.Conversation, error) {
	c, err := s.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	moves := in.Title != nil || in.Model != nil
	// A turn may be writing the summary again, over what the person corrects.
	waits := moves || in.Summary != nil
	if in.Title != nil {
		*in.Title = strings.TrimSpace(*in.Title)
	}
	if in.Summary != nil {
		*in.Summary = strings.TrimSpace(*in.Summary)
	}
	if !in.Valid() || in.Title != nil && (*in.Title == "" || utf8.RuneCountInString(*in.Title) > wire.MaxTitle) || in.Summary != nil && (*in.Summary == "" || len(*in.Summary) > settings.MaxChatInstructions) {
		return c, assistant.ErrInput
	}
	// Renaming keeps a model that has since gone.
	var preset *asking.Preset
	if in.Model != nil && *in.Model != c.Model {
		chosen, err := s.Texts().Model(ctx, a, *in.Model)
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
				return ErrRunning
			}
			if err := setUp(ctx, tx, in.ID, preset.ChatPreset); err != nil {
				return err
			}
			in.Model = nil
		}
		var err error
		var summary string
		var to int64
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title_auto=title_auto AND title=coalesce(?1,title),
			title=coalesce(?1,title),model=coalesce(?2,model),room_left=CASE WHEN ?2 IS NULL THEN room_left ELSE -1 END,
			temperature=CASE WHEN ?2 IS NULL THEN temperature ELSE ?12 END,top_p=CASE WHEN ?2 IS NULL THEN top_p ELSE ?13 END,
			fallback_model=CASE WHEN ?2 IS NULL THEN fallback_model ELSE coalesce(?14,'') END,updated_at=CASE WHEN ?8 THEN ?3 ELSE updated_at END,
			instructions=coalesce(?6,instructions),thinking=coalesce(?7,thinking),pinned=coalesce(?9,pinned),variety=coalesce(?10,variety),
			servers=coalesce(?11,servers),enhance=coalesce(?17,enhance),
			enhance_add_ons=CASE WHEN ?15 THEN NULL ELSE coalesce(?16,enhance_add_ons) END,
			summary=coalesce(?18,summary),summary_corrected=CASE WHEN ?18 IS NULL THEN summary_corrected ELSE 1 END
			WHERE account_id=?4 AND id=?5 AND (NOT ?19 OR status<>'running') RETURNING `+fields+`,summary,summary_to`,
			in.Title, in.Model, time.Now().UnixMilli(), a.ID, in.ID, in.Instructions, in.Thinking, moves, in.Pinned, in.Variety, in.ServersJSON(), in.Temperature, in.TopP, in.FallbackModel,
			in.EnhanceDefault, wire.ListJSON(in.EnhanceAddOns), in.Enhance, in.Summary, waits), &summary, &to)
		c.Summary, c.SummaryTo = summary, to
		if err == sql.ErrNoRows {
			return ErrRunning
		}
		if err != nil || in.Title == nil {
			return err
		}
		return retitle(ctx, tx, a.ID, in.ID, c.Title)
	})
	if err != nil {
		return c, err
	}
	return s.Changed(a.ID, c), nil
}

func (s *Service) Delete(ctx context.Context, a accounts.Account, in wire.ConversationPath) (plugin.None, error) {
	if _, err := s.Lookup(ctx, a.ID, in.ID); err != nil {
		return plugin.None{}, err
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `DELETE FROM chat_conversations WHERE account_id=? AND id=? AND status<>'running'
			RETURNING id`, a.ID, in.ID).Scan(&in.ID)
		if err == sql.ErrNoRows {
			return ErrRunning
		}
		return err
	})
	if err == nil {
		plugin.ChatDeleted.Publish(s.Publish, a.ID, events.Removed{ID: in.ID})
	}
	return plugin.None{}, err
}

// Version shows another version of a message: the thread follows it to its newest reply.
func (s *Service) Version(ctx context.Context, a accounts.Account, in wire.MessagePath) (wire.Conversation, error) {
	c, err := s.Lookup(ctx, a.ID, in.ID)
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
				err = ErrRunning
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
func (s *Service) showFrom(ctx context.Context, account int64, conversation string, after int64) error {
	items, err := s.Records(ctx, account, conversation, after, false)
	if err != nil {
		return err
	}
	MessagesRemoved.Publish(s.Publish, account, wire.RemovedAfter{After: after, ConversationID: conversation})
	for _, m := range items {
		if m.Queue == "" {
			MessageSaved.Publish(s.Publish, account, wire.ThreadMessage{ConversationID: conversation, Message: m})
		}
	}
	return nil
}

// Fork copies a conversation up to and including a message, with the results of any tool calls it
// made, into a new conversation on the same model.
func (s *Service) Fork(ctx context.Context, a accounts.Account, in wire.ForkRequest) (wire.Conversation, error) {
	c, err := s.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	const suffix = " (fork)"
	f := wire.Conversation{ID: rand.Text(), Title: wording.Truncate(c.Title, wire.MaxTitle-len(suffix)) + suffix, Model: c.Model, Status: "idle",
		UpdatedAt: time.Now().UnixMilli(), Instructions: c.Instructions, Thinking: c.Thinking, Variety: c.Variety, Servers: c.Servers, Characters: c.Characters,
		Enhance: c.Enhance, EnhanceAddOns: c.EnhanceAddOns, Temperature: c.Temperature, TopP: c.TopP, FallbackModel: c.FallbackModel}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, branch+`SELECT turn FROM chat_messages WHERE id=?2 AND id IN branch AND role IN ('user','assistant')`,
			c.ID, in.MessageID).Scan(&f.Turn)
		if errors.Is(err, sql.ErrNoRows) {
			return assistant.ErrInput
		}
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto,instructions,thinking,variety,servers,enhance,enhance_add_ons,temperature,top_p,fallback_model)
			SELECT ?,?,?,?,?,'',?,?,0,?,?,?,servers,enhance,enhance_add_ons,temperature,top_p,fallback_model FROM chat_conversations WHERE id=?`, f.ID, a.ID, f.Title, f.Model, f.Status, f.Turn, f.UpdatedAt, f.Instructions, f.Thinking, f.Variety, c.ID); err != nil {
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
		items, err := database.Collect(rows, func(rows *sql.Rows) (copied, error) {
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
	s.Changed(a.ID, f)
	return f, nil
}

// SetUnsent saves the message the person is writing in a conversation, so another device opens
// the chat with it.
func (s *Service) SetUnsent(ctx context.Context, a accounts.Account, in wire.UnsentMessage) (plugin.None, error) {
	if len(in.Unsent) > settings.MaxChatDraft {
		return plugin.None{}, assistant.ErrInput
	}
	return plugin.None{}, s.saveUnsent(ctx, a.ID, in.ID, in.Unsent, func(old string) bool { return in.Was == nil || old == *in.Was })
}

// ClearSent clears a conversation's unsent message once it is sent. One saved since, such as from
// another device, stays. Text files the message box holds follow its words.
func (s *Service) ClearSent(ctx context.Context, account int64, id, content string) error {
	return s.saveUnsent(ctx, account, id, "", func(old string) bool {
		old = strings.TrimSpace(old)
		return content == old || strings.HasPrefix(content, old+"\n\n```")
	})
}

// saveUnsent replaces a conversation's unsent message where replaces allows it, and tells the
// account's other devices of one cleared. They read the conversation again, so no event holds the text.
func (s *Service) saveUnsent(ctx context.Context, account int64, id, text string, replaces func(old string) bool) error {
	cleared := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var old string
		if err := tx.QueryRowContext(ctx, `SELECT draft FROM chat_conversations WHERE account_id=? AND id=?`, account, id).Scan(&old); err != nil {
			return err
		}
		if old == text || !replaces(old) {
			return nil
		}
		cleared = text == ""
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET draft=? WHERE account_id=? AND id=?`, text, account, id)
		return err
	})
	if err == nil && cleared {
		UnsentCleared.Publish(s.Publish, account, wire.ClearedUnsent{ConversationID: id})
	}
	return err
}
