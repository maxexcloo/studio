package conversations

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

var ErrBlind = errors.New("This text model cannot read images")

var ErrNoMessage = errors.New("This chat has no message to answer")

var ErrIdle = errors.New("No reply is running in this conversation")

var ErrMade = errors.New("This chat has already been started")

var ErrRunning = errors.New("A reply is already running in this conversation")

// Change is what a turn does to its conversation as it starts: it returns the message the thread
// continues from (nil for its head) and the messages to append.
type Change func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error)

// Saying starts a turn with messages after the conversation's head, or with none carries on from it.
func Saying(items ...wire.Message) Change {
	return func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, items, nil
	}
}

// Sending starts a turn with a queued message, moving it to the end of the conversation.
func Sending(id int64) Change {
	return func(ctx context.Context, tx *sql.Tx, c wire.Conversation) (*int64, []wire.Message, error) {
		m, err := scanMessage(tx.QueryRowContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=? AND id=? AND queue<>'' RETURNING "+messageFields, c.ID, id))
		if errors.Is(err, sql.ErrNoRows) {
			err = assistant.ErrInput
		}
		m.Queue = ""
		return nil, []wire.Message{m}, err
	}
}

// Resending starts a turn with a new version of a message beside it.
func Resending(id int64, user wire.Message) Change {
	return func(ctx context.Context, tx *sql.Tx, c wire.Conversation) (*int64, []wire.Message, error) {
		var role string
		var before int64
		err := tx.QueryRowContext(ctx, branch+`SELECT role,parent FROM chat_messages WHERE conversation_id=?1 AND id=?2 AND id IN branch`,
			c.ID, id).Scan(&role, &before)
		if errors.Is(err, sql.ErrNoRows) || err == nil && role != "user" {
			err = assistant.ErrInput
		}
		return &before, []wire.Message{user}, err
	}
}

// Regenerating starts a turn from a user message (or a reply's user message), the last for 0.
func Regenerating(id int64) Change {
	return func(ctx context.Context, tx *sql.Tx, c wire.Conversation) (*int64, []wire.Message, error) {
		var user int64
		err := tx.QueryRowContext(ctx, branch+`SELECT id FROM chat_messages WHERE id IN branch AND role='user'
			AND (?2=0 OR id=?2 OR (id<?2 AND EXISTS (SELECT 1 FROM chat_messages WHERE id=?2 AND id IN branch AND role='assistant')))
			ORDER BY id DESC LIMIT 1`, c.ID, id).Scan(&user)
		if errors.Is(err, sql.ErrNoRows) {
			err = assistant.ErrInput
		}
		return &user, nil, err
	}
}

// Allowing starts a turn with the person's answer to a held call, letting what it allows run next.
func Allowing(account int64, allowance, answer string) Change {
	return func(ctx context.Context, tx *sql.Tx, c wire.Conversation) (*int64, []wire.Message, error) {
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET allowed=? WHERE id=? AND account_id=?`, allowance, c.ID, account)
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: answer}}}, err
	}
}

// UseAllowance reports whether the person allowed this call for the chat's next one, using the
// allowance up; a failure to read it holds the call.
func (s *Service) UseAllowance(ctx context.Context, account int64, id, allowance string) bool {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE chat_conversations SET allowed='' WHERE id=? AND account_id=? AND allowed=? RETURNING id`,
			id, account, allowance).Scan(&id)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Read a chat's allowed tool", "conversation", id, "error", err)
	}
	return err == nil
}

// Create saves a new conversation, set up as a preset does and then as the settings given say.
func (s *Service) Create(ctx context.Context, account int64, c wire.Conversation, in wire.ConversationSettings, preset *asking.Preset) (wire.Conversation, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		added, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto,instructions)
			VALUES (?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO NOTHING`, c.ID, account, c.Title, c.Model, c.Status, "", "", c.UpdatedAt, c.Instructions)
		if err != nil {
			return err
		}
		if n, err := added.RowsAffected(); err != nil || n != 1 {
			return cmp.Or(err, ErrMade)
		}
		if preset != nil {
			if err = setUp(ctx, tx, c.ID, preset.ChatPreset); err != nil {
				return err
			}
		}
		if in.Characters != nil {
			if err = setCharacters(ctx, tx, account, c.ID, *in.Characters); err != nil {
				return err
			}
		}
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET instructions=coalesce(?2,instructions),thinking=coalesce(?3,thinking),
			variety=coalesce(?4,variety),temperature=coalesce(?5,temperature),top_p=coalesce(?6,top_p),fallback_model=coalesce(?7,fallback_model),
			servers=coalesce(?8,servers),enhance=coalesce(?11,enhance),
			enhance_add_ons=CASE WHEN ?9 THEN NULL ELSE coalesce(?10,enhance_add_ons) END WHERE id=?1 RETURNING `+fields,
			c.ID, in.Instructions, in.Thinking, in.Variety, in.Temperature, in.TopP, in.FallbackModel, in.ServersJSON(), in.EnhanceDefault, wire.ListJSON(in.EnhanceAddOns), in.Enhance))
		return err
	})
	return c, err
}

// Discard removes a conversation whose first message wasn't sent.
func (s *Service) Discard(ctx context.Context, account int64, id string) {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM chat_conversations WHERE id=? AND account_id=? AND head=0", id, account)
		return err
	}); err != nil {
		slog.Warn("Remove a chat whose first message wasn't sent", "conversation", id, "error", err)
	}
}

// StartTurn makes the conversation run a turn on the chosen model, which becomes the conversation's; a
// preset sets the conversation up as it does. It returns the messages change added and, where the thread
// continues from an earlier message, which.
func (s *Service) StartTurn(ctx context.Context, a accounts.Account, c wire.Conversation, chosen choosing.Choice, change Change) (_ wire.Conversation, after *int64, records []wire.Message, err error) {
	last := c.Turn
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		// Another model drops the sampling and fallback a preset set with the one before.
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='running',turn=?1,error='',next='[]',updated_at=?3,
			temperature=CASE WHEN model=?2 THEN temperature END,top_p=CASE WHEN model=?2 THEN top_p END,
			fallback_model=CASE WHEN model=?2 THEN fallback_model ELSE '' END,model=?2
			WHERE id=?4 AND account_id=?5 AND model=?6 AND status<>'running' RETURNING `+fields,
			rand.Text(), chosen.ID, time.Now().UnixMilli(), c.ID, a.ID, c.Model))
		if errors.Is(err, sql.ErrNoRows) {
			return ErrRunning
		}
		if err != nil {
			return err
		}
		if chosen.Preset != nil {
			if err = setUp(ctx, tx, c.ID, chosen.Preset.ChatPreset); err != nil {
				return err
			}
			if c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE id=?", c.ID)); err != nil {
				return err
			}
		}
		var items []wire.Message
		if after, items, err = change(ctx, tx, c); err != nil {
			return err
		}
		// The thread continues from there; what followed stays as another version.
		if after != nil {
			if err = setHead(ctx, tx, c.ID, *after); err != nil {
				return err
			}
		}
		if records, err = AppendMessages(ctx, tx, c, items...); err != nil {
			return err
		}
		// A turn that carries on from its saved messages stays the one it was, so what it queues
		// joins the same run.
		if after == nil && len(items) == 0 && last != "" {
			c.Turn = last
			if _, err = tx.ExecContext(ctx, "UPDATE chat_conversations SET turn=? WHERE id=?", last, c.ID); err != nil {
				return err
			}
		}
		var empty bool
		if err = tx.QueryRowContext(ctx, "SELECT head=0 FROM chat_conversations WHERE id=?", c.ID).Scan(&empty); err != nil {
			return err
		}
		if empty {
			return ErrNoMessage
		}
		if !chosen.Capabilities.ImageInput {
			var images bool
			err = tx.QueryRowContext(ctx, branch+`SELECT COALESCE(json_array_length(value,'$.images'),0)>0 FROM chat_messages
				WHERE id IN branch AND role='user' ORDER BY id DESC LIMIT 1`, c.ID).Scan(&images)
			if err == nil && images {
				err = ErrBlind
			}
		}
		if err == nil && !chosen.Capabilities.Documents {
			var pdfs bool
			err = tx.QueryRowContext(ctx, branch+`SELECT EXISTS (SELECT 1 FROM json_each(chat_messages.value,'$.files') f WHERE f.value->>'mime'=?2) FROM chat_messages
				WHERE id IN branch AND role='user' ORDER BY id DESC LIMIT 1`, c.ID, files.PDF).Scan(&pdfs)
			if err == nil && pdfs {
				err = files.ErrDocuments
			}
		}
		return err
	})
	return c, after, records, err
}

// StartCall makes the conversation run a turn that is one call the person made, on the model it is on.
func (s *Service) StartCall(ctx context.Context, account int64, c wire.Conversation, call radiance.ChatCall) (wire.Conversation, []wire.Message, error) {
	var saved []wire.Message
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='running',turn=?,error='',next='[]',updated_at=?
			WHERE id=? AND account_id=? AND status<>'running' RETURNING `+fields, rand.Text(), time.Now().UnixMilli(), c.ID, account))
		if errors.Is(err, sql.ErrNoRows) {
			return ErrRunning
		}
		if err == nil {
			saved, err = AppendMessages(ctx, tx, c, wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}})
		}
		return err
	})
	return c, saved, err
}

// EndTurn leaves the conversation with a status, and why where it failed, once its turn has ended, saving the
// turn's last message where there is one.
func (s *Service) EndTurn(ctx context.Context, account int64, c wire.Conversation, status, message string, last *wire.Message) (records []wire.Message, err error) {
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if last != nil {
			var err error
			records, err = AppendMessages(ctx, tx, c, *last)
			if err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET status=?,error=?,updated_at=?
			WHERE id=? AND account_id=? AND turn=?`, status, message, time.Now().UnixMilli(), c.ID, account, c.Turn)
		return err
	})
	return records, err
}

// cutTurn is a turn Studio's shutdown cut.
type cutTurn struct {
	Account int64
	ID      string
}

// CutTurns ends the turns a shutdown cut and lists them. begun names the conversations whose turns began since, and
// is asked once no other can start.
func (s *Service) CutTurns(ctx context.Context, begun func() []string) (cuts []cutTurn, err error) {
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// An empty list, as null would match no conversation.
		ours, err := json.Marshal(append([]string{}, begun()...))
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `UPDATE chat_conversations SET status='idle' WHERE status='running' AND id NOT IN (SELECT value FROM json_each(?)) RETURNING account_id,id`, string(ours))
		if err != nil {
			return err
		}
		cuts, err = database.Collect(rows, func(rows *sql.Rows) (cutTurn, error) {
			var c cutTurn
			return c, rows.Scan(&c.Account, &c.ID)
		})
		return err
	})
	return cuts, err
}

// FailCut fails a turn a shutdown cut that couldn't start again, which offers Retry.
func (s *Service) FailCut(ctx context.Context, cut cutTurn) {
	ctx = context.WithoutCancel(ctx)
	var changed wire.Conversation
	if s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		changed, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='failed',error='Studio restarted during this reply',
			updated_at=? WHERE id=? AND status<>'running' RETURNING `+fields, time.Now().UnixMilli(), cut.ID))
		return err
	}) == nil {
		s.Changed(cut.Account, changed)
	}
}

// QueueMessage saves a message to wait behind the running turn, ErrIdle when none runs.
func (s *Service) QueueMessage(ctx context.Context, account int64, id string, queued wire.Message) (c wire.Conversation, _ wire.Message, err error) {
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE account_id=? AND id=? AND status='running'", account, id))
		if errors.Is(err, sql.ErrNoRows) {
			return ErrIdle
		}
		if err == nil {
			var saved []wire.Message
			saved, err = AppendMessages(ctx, tx, c, queued)
			if err == nil {
				queued = saved[0]
			}
		}
		return err
	})
	return c, queued, err
}

// SteerQueued has a queued message wait for the running turn's next step, sql.ErrNoRows when no turn runs.
func (s *Service) SteerQueued(ctx context.Context, conversation string, id int64) (m wire.Message, err error) {
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		m, err = scanMessage(tx.QueryRowContext(ctx, `UPDATE chat_messages SET queue='steer' WHERE conversation_id=?1 AND id=?2 AND queue<>''
			AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND status='running') RETURNING `+messageFields, conversation, id))
		return err
	})
	return m, err
}

// NextQueued is the conversation's next queued message, steering ones first, or sql.ErrNoRows.
func (s *Service) NextQueued(ctx context.Context, conversation string) (id int64, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT id FROM chat_messages WHERE conversation_id=? AND queue<>''
			ORDER BY queue='steer' DESC,id LIMIT 1`, conversation).Scan(&id)
	})
	return id, err
}

// Steered moves the conversation's steering messages into the running turn, returning them sent.
func (s *Service) Steered(ctx context.Context, account int64, c wire.Conversation) ([]wire.Message, error) {
	var removed []int64
	var saved []wire.Message
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=? AND queue='steer' RETURNING "+messageFields, c.ID)
		if err != nil {
			return err
		}
		items, err := database.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return scanMessage(rows) })
		if err != nil || len(items) == 0 {
			return err
		}
		slices.SortFunc(items, func(a, b wire.Message) int { return cmp.Compare(a.ID, b.ID) })
		for i := range items {
			removed = append(removed, items[i].ID)
			items[i].Queue = ""
		}
		saved, err = AppendMessages(ctx, tx, c, items...)
		return err
	})
	if err != nil || len(saved) == 0 {
		return nil, err
	}
	MessagesDeleted.Publish(s.Publish, account, wire.DeletedMessages{ConversationID: c.ID, IDs: removed})
	for _, m := range saved {
		MessageSaved.Publish(s.Publish, account, wire.ThreadMessage{ConversationID: c.ID, Message: m})
	}
	return saved, nil
}

// AskedIn is what the person asked in a turn, once the chat makes pictures or video, each by the message it
// follows: a message and its edits share that, so they count as one request.
func (s *Service) AskedIn(ctx context.Context, account int64, c wire.Conversation) (asked []request, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT parent,content FROM chat_messages WHERE conversation_id=?1 AND turn=?2 AND role='user' AND queue=''
			AND EXISTS (SELECT 1 FROM jobs WHERE account_id=?3 AND origin='chat' AND origin_ref=?1) ORDER BY id`, c.ID, c.Turn, account)
		if err != nil {
			return err
		}
		asked, err = database.Collect(rows, func(rows *sql.Rows) (request, error) {
			var parent int64
			var text string
			err := rows.Scan(&parent, &text)
			return request{fmt.Sprintf("chat:%s:%d", c.ID, parent), text}, err
		})
		return err
	})
	return asked, err
}

// request is what the person asked in a turn, and the source Taste knows it by.
type request struct{ Source, Text string }
