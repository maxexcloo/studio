package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

type newMessage struct {
	conversationPath
	Content  string  `json:"content"`
	Images   []int64 `json:"images,omitempty"`
	Files    []int64 `json:"files,omitempty"`
	Model    string  `json:"model,omitempty"`
	Steer    bool    `json:"steer,omitempty"`
	TimeZone string  `json:"timeZone,omitempty"`
}

// start answers a new message, on another model when the form names one, such as when the
// conversation's model is gone. While a reply runs, the message waits for it to end or, with steer,
// for its next step.
func (s *service) start(ctx context.Context, a store.Account, in newMessage) (Conversation, error) {
	user, err := s.userMessage(ctx, a.ID, in.Content, in.Images, in.Files)
	if err != nil {
		return Conversation{}, err
	}
	user.TimeZone = in.TimeZone
	s.Queue.Attend()
	// A sent message is no longer the conversation's unsent one.
	sent := func(c Conversation) (Conversation, error) {
		if err := s.saveUnsent(ctx, a.ID, c.ID, ""); err != nil {
			slog.Warn("Clear a chat's unsent message", "conversation", c.ID, "error", err)
		}
		return c, nil
	}
	// Each try either starts a turn or queues behind a running one; a turn ending in between retries.
	for range 3 {
		var c Conversation
		c, err = s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
			return nil, []Message{user}, nil
		})
		if !errors.Is(err, errRunning) {
			if err != nil {
				return c, err
			}
			return sent(c)
		}
		queued := user
		queued.Queue = "next"
		if in.Steer {
			queued.Queue = "steer"
		}
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE account_id=? AND id=? AND status='running'", a.ID, in.ID))
			if errors.Is(err, sql.ErrNoRows) {
				return errIdle
			}
			if err == nil {
				var saved []Message
				saved, err = appendMessages(ctx, tx, c, queued)
				if err == nil {
					queued = saved[0]
				}
			}
			return err
		})
		if errors.Is(err, errIdle) {
			continue
		}
		if err != nil {
			return c, err
		}
		messageSaved.Publish(s.Publish, a.ID, threadMessage{c.ID, queued})
		if in.Steer {
			s.steerBatch(c.ID)
		}
		return sent(c)
	}
	return Conversation{}, err
}

// steer sends a queued message into the running turn at its next step, or starts a turn with it
// when none is running.
func (s *service) steer(ctx context.Context, a store.Account, in messagePath) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	for range 3 {
		var m Message
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			m, err = scanMessage(tx.QueryRowContext(ctx, `UPDATE chat_messages SET queue='steer' WHERE conversation_id=?1 AND id=?2 AND queue<>''
				AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND status='running') RETURNING `+messageFields, c.ID, in.MessageID))
			return err
		})
		if err == nil {
			messageSaved.Publish(s.Publish, a.ID, threadMessage{c.ID, m})
			s.steerBatch(c.ID)
			return c, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			break
		}
		c, err = s.send(ctx, a, c.ID, in.MessageID, radiance.Loading(ctx))
		if !errors.Is(err, errRunning) {
			break
		}
	}
	return c, err
}

// send starts a turn with a queued message, moving it to the end of the conversation.
func (s *service) send(ctx context.Context, a store.Account, conversation string, id int64, loading func(string)) (Conversation, error) {
	c, err := s.begin(ctx, a, conversation, "", loading, func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		m, err := scanMessage(tx.QueryRowContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=? AND id=? AND queue<>'' RETURNING "+messageFields, c.ID, id))
		if errors.Is(err, sql.ErrNoRows) {
			err = assistant.ErrInput
		}
		m.Queue = ""
		return nil, []Message{m}, err
	})
	if err == nil {
		messagesDeleted.Publish(s.Publish, a.ID, deletedMessages{c.ID, []int64{id}})
	}
	return c, err
}

// next starts a turn with the conversation's next queued message, steering ones first, if any.
func (s *service) next(account int64, conversation string, loading func(string)) {
	ctx := s.Context
	a, err := s.Store.EnabledAccount(ctx, account)
	if err != nil {
		return
	}
	var id int64
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT id FROM chat_messages WHERE conversation_id=? AND queue<>''
			ORDER BY queue='steer' DESC,id LIMIT 1`, conversation).Scan(&id)
	})
	if err == nil {
		_, err = s.send(ctx, a, conversation, id, loading)
	}
	// A turn someone started meanwhile takes the queue up when it ends.
	if err != nil && !errors.Is(err, sql.ErrNoRows) && !errors.Is(err, errRunning) && !errors.Is(err, assistant.ErrStopping) {
		slog.Warn("Start a queued chat message", "conversation", conversation, "error", err)
	}
}

// steered moves the conversation's steering messages into the running turn, returning them sent.
func (s *service) steered(ctx context.Context, account int64, c Conversation) ([]Message, error) {
	var removed []int64
	var saved []Message
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=? AND queue='steer' RETURNING "+messageFields, c.ID)
		if err != nil {
			return err
		}
		items, err := store.Collect(rows, func(rows *sql.Rows) (Message, error) { return scanMessage(rows) })
		if err != nil || len(items) == 0 {
			return err
		}
		slices.SortFunc(items, func(a, b Message) int { return cmp.Compare(a.ID, b.ID) })
		for i := range items {
			removed = append(removed, items[i].ID)
			items[i].Queue = ""
		}
		saved, err = appendMessages(ctx, tx, c, items...)
		return err
	})
	if err != nil || len(saved) == 0 {
		return nil, err
	}
	messagesDeleted.Publish(s.Publish, account, deletedMessages{c.ID, removed})
	for _, m := range saved {
		messageSaved.Publish(s.Publish, account, threadMessage{c.ID, m})
	}
	return saved, nil
}

type editedMessage struct {
	messagePath
	Content  string  `json:"content"`
	Images   []int64 `json:"images,omitempty"`
	Files    []int64 `json:"files,omitempty"`
	Model    string  `json:"model,omitempty"`
	TimeZone string  `json:"timeZone,omitempty"`
}

// resend answers an edited user message as a new version beside it, which the thread then follows,
// on another model when the form names one.
func (s *service) resend(ctx context.Context, a store.Account, in editedMessage) (Conversation, error) {
	user, err := s.userMessage(ctx, a.ID, in.Content, in.Images, in.Files)
	if err != nil {
		return Conversation{}, err
	}
	user.TimeZone = in.TimeZone
	return s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		var role string
		var before int64
		err := tx.QueryRowContext(ctx, branch+`SELECT role,parent FROM chat_messages WHERE conversation_id=?1 AND id=?2 AND id IN branch`,
			c.ID, in.MessageID).Scan(&role, &before)
		if errors.Is(err, sql.ErrNoRows) || err == nil && role != "user" {
			err = assistant.ErrInput
		}
		return &before, []Message{user}, err
	})
}

type regenerateRequest struct {
	conversationPath
	MessageID int64  `json:"messageId,omitempty"`
	Model     string `json:"model,omitempty"`
	Continue  bool   `json:"continue,omitempty"`
}

// regenerate answers a user message (or a reply's user message) again as a new version, the last
// unless the form names one, on another model when the form names one. With continue, a failed
// reply resumes from its saved messages rather than starting from scratch.
func (s *service) regenerate(ctx context.Context, a store.Account, in regenerateRequest) (Conversation, error) {
	if in.Continue {
		c, err := s.lookup(ctx, a.ID, in.ID)
		if err != nil {
			return c, err
		}
		if c.Status != "failed" {
			return c, assistant.ErrInput
		}
		return s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
			return nil, nil, nil
		})
	}
	return s.begin(ctx, a, in.ID, in.Model, radiance.Loading(ctx), func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		var user int64
		err := tx.QueryRowContext(ctx, branch+`SELECT id FROM chat_messages WHERE id IN branch AND role='user'
			AND (?2=0 OR id=?2 OR (id<?2 AND EXISTS (SELECT 1 FROM chat_messages WHERE id=?2 AND id IN branch AND role='assistant')))
			ORDER BY id DESC LIMIT 1`, c.ID, in.MessageID).Scan(&user)
		if errors.Is(err, sql.ErrNoRows) {
			err = assistant.ErrInput
		}
		return &user, nil, err
	})
}

// remove deletes a queued message, or a user message with its reply or a reply alone unless a reply
// is running, as removeTurn does.
func (s *service) remove(ctx context.Context, a store.Account, in messagePath) (plugin.None, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return plugin.None{}, err
	}
	id := in.MessageID
	removed := []int64{}
	var shown *int64
	settled := false
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var queued bool
		err := tx.QueryRowContext(ctx, "SELECT queue<>'' FROM chat_messages WHERE conversation_id=? AND id=?", c.ID, id).Scan(&queued)
		if errors.Is(err, sql.ErrNoRows) {
			return assistant.ErrInput
		}
		if err == nil && !queued && c.Status == "running" {
			err = errRunning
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
	messagesDeleted.Publish(s.Publish, a.ID, deletedMessages{c.ID, removed})
	if settled {
		s.changed(a.ID, c)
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
	line, err := store.Collect(rows, func(rows *sql.Rows) (node, error) {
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
	versions, err := store.Collect(rows, func(rows *sql.Rows) (int64, error) {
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
	all, err := store.Collect(rows, func(rows *sql.Rows) (node, error) {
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

func (s *service) stop(ctx context.Context, a store.Account, in conversationPath) (plugin.None, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return plugin.None{}, err
	}
	s.mu.Lock()
	cancel, ok := s.running[c.ID]
	s.mu.Unlock()
	if !ok {
		return plugin.None{}, errIdle
	}
	cancel(errStopped)
	return plugin.None{}, nil
}

// userMessage is a user message with its content and images, which must be the account's own.
func (s *service) userMessage(ctx context.Context, account int64, content string, images, files []int64) (Message, error) {
	content = strings.TrimSpace(content)
	// Up to 64 KB of text.
	if content == "" && len(images) == 0 && len(files) == 0 || len(content) > 64<<10 {
		return Message{}, assistant.ErrInput
	}
	if len(images) > 8 {
		return Message{}, errImages
	}
	if len(images) > 0 {
		for i, id := range images {
			if slices.Contains(images[:i], id) {
				return Message{}, errImages
			}
		}
		found, err := s.Store.MediaByID(ctx, account, images)
		if err != nil {
			return Message{}, err
		}
		for _, id := range images {
			item, ok := found[id]
			if !ok || item.Kind != "image" {
				return Message{}, errImages
			}
		}
	}
	attached, err := s.attachedFiles(ctx, account, files)
	if err != nil {
		return Message{}, err
	}
	return Message{Role: "user", Content: content, Images: images, Files: attached}, nil
}

// begin starts a turn in the conversation, on model when it names one, which becomes the
// conversation's; a preset's ID sets the conversation up as the preset does. As it starts, change returns the message the thread continues from (nil for its
// head) and the messages to append; the turn answers the last user message. When the turn ends, done
// or stopped, the next queued message starts the following one; a failed turn leaves the queue waiting.
func (s *service) begin(ctx context.Context, a store.Account, id, model string, loading func(string),
	change func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error)) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, id)
	if err != nil {
		return c, err
	}
	if c.Status == "running" {
		return c, errRunning
	}
	last := c.Turn
	chosen, err := s.Model(ctx, a, cmp.Or(model, c.Model))
	if err != nil {
		return c, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return c, assistant.ErrStopping
	}
	var after *int64
	var records []Message
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		// Another model drops the sampling and fallback a preset set with the one before.
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='running',turn=?1,error='',next='[]',updated_at=?3,
			temperature=CASE WHEN model=?2 THEN temperature END,top_p=CASE WHEN model=?2 THEN top_p END,
			fallback_model=CASE WHEN model=?2 THEN fallback_model ELSE '' END,model=?2
			WHERE id=?4 AND account_id=?5 AND model=?6 AND status<>'running' RETURNING `+fields,
			rand.Text(), chosen.ID, time.Now().UnixMilli(), c.ID, a.ID, c.Model))
		if errors.Is(err, sql.ErrNoRows) {
			return errRunning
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
		var items []Message
		if after, items, err = change(ctx, tx, c); err != nil {
			return err
		}
		// The thread continues from there; what followed stays as another version.
		if after != nil {
			if err = setHead(ctx, tx, c.ID, *after); err != nil {
				return err
			}
		}
		if records, err = appendMessages(ctx, tx, c, items...); err != nil {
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
			return errNoMessage
		}
		if !chosen.Capabilities.ImageInput {
			var images bool
			err = tx.QueryRowContext(ctx, branch+`SELECT COALESCE(json_array_length(value,'$.images'),0)>0 FROM chat_messages
				WHERE id IN branch AND role='user' ORDER BY id DESC LIMIT 1`, c.ID).Scan(&images)
			if err == nil && images {
				err = errBlind
			}
		}
		if err == nil && !chosen.Capabilities.Documents {
			var pdfs bool
			err = tx.QueryRowContext(ctx, branch+`SELECT EXISTS (SELECT 1 FROM json_each(chat_messages.value,'$.files') f WHERE f.value->>'mime'=?2) FROM chat_messages
				WHERE id IN branch AND role='user' ORDER BY id DESC LIMIT 1`, c.ID, pdf).Scan(&pdfs)
			if err == nil && pdfs {
				err = errDocuments
			}
		}
		return err
	})
	if err != nil {
		return c, err
	}
	// s.mu is held here, and a turn starting waits for nothing yet.
	conversationChanged.Publish(s.Publish, a.ID, c)
	if after != nil {
		messagesRemoved.Publish(s.Publish, a.ID, removedAfter{*after, c.ID})
	}
	for _, m := range records {
		messageSaved.Publish(s.Publish, a.ID, threadMessage{c.ID, m})
	}
	work, cancel := context.WithCancelCause(radiance.WithTrace(radiance.WithLoading(s.Context, loading)))
	s.running[c.ID] = cancel
	s.wg.Go(func() {
		if !radiance.CloudModel(c.Model) {
			slog.Info("Chat reply goes to Radiance", "conversation", c.ID, "model", c.Model, "trace", radiance.Trace(work))
		}
		last, err := s.reply(queue.WithRequest(work), a, c, chosen)
		s.mu.Lock()
		delete(s.running, c.ID)
		s.mu.Unlock()
		s.finish(work, a, c, last, err)
		s.learn(a.ID, c)
		if err == nil || errors.Is(context.Cause(work), errStopped) {
			s.next(a.ID, c.ID, loading)
			// Titling follows, so the next queued message needn't wait for it.
			if last != nil {
				s.title(s.Context, a, c, last.Content)
				s.offerNext(s.Context, a, c, last.Content)
			} else if err == nil {
				// A reply that asked a question offers its own choices.
				s.title(s.Context, a, c, "")
			}
		}
		cancel(nil)
	})
	return c, nil
}

// reply answers the conversation's last user message with its model or, where that fails or refuses,
// with its fallback, which carries on from what the thread has saved under the same settings. A
// refusal stands where the fallback fails.
func (s *service) reply(ctx context.Context, a store.Account, c Conversation, chosen radiance.Model) (*Message, error) {
	backup, usable := radiance.Model{}, false
	if c.FallbackModel != "" && c.FallbackModel != c.Model {
		var err error
		if backup, err = s.Model(ctx, a, c.FallbackModel); err == nil {
			usable = true
		} else if !errors.Is(err, assistant.ErrModel) {
			slog.Warn("Chat could not look up a fallback model", "conversation", c.ID, "model", c.FallbackModel, "error", err)
		}
	}
	if !usable {
		c.FallbackModel = ""
		return s.turn(ctx, a.ID, c, chosen)
	}
	last, err := s.turn(ctx, a.ID, c, chosen)
	refused := err == nil && last != nil && radiance.Declined(last.Content, nil)
	if ctx.Err() != nil || !refused && !modelFailed(err) {
		return last, err
	}
	slog.Info("A chat's fallback model replies", "conversation", c.ID, "model", c.Model, "fallback", backup.ID, "refused", refused, "trace", radiance.Trace(ctx), "error", err)
	// What the first model streamed leaves the open thread.
	draftDropped.Publish(s.Publish, a.ID, droppedDraft{c.ID})
	c.Model, c.FallbackModel = backup.ID, ""
	other, otherErr := s.turn(radiance.Because(ctx, backup.ID, store.ReasonFallback), a.ID, c, backup)
	if refused && otherErr != nil && ctx.Err() == nil {
		draftDropped.Publish(s.Publish, a.ID, droppedDraft{c.ID})
		return last, nil
	}
	return other, otherErr
}

// modelFailed reports whether a turn ended because its model could not answer or refused, rather than
// by Studio's own rules or records.
func modelFailed(err error) bool {
	if err == nil || errors.Is(err, safety.ErrRefused) {
		return false
	}
	if _, ok := errors.AsType[*radiance.HTTPError](err); ok {
		return true
	}
	if _, ok := errors.AsType[*radiance.StreamError](err); ok {
		return true
	}
	if _, ok := errors.AsType[*remote.Error](err); ok {
		return true
	}
	if _, ok := errors.AsType[queue.HeldError](err); ok {
		return true
	}
	return errors.Is(err, radiance.ErrRefused) || errors.Is(err, radiance.ErrEnded) || errors.Is(err, radiance.ErrUnusable) || errors.Is(err, errBlank) ||
		errors.Is(err, assistant.ErrModel) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, context.DeadlineExceeded) || radiance.Lost(err)
}

// claimsResults reports whether a reply says it made or queued media, as "Here are 20 new ones".
// "Here are" alone opens plenty of plain answers, so it counts only before media.
var claimsResults = regexp.MustCompile(`(?i)\b(here(?:['’]s| are| is) (?:\d+|your|the|some)(?: [\w-]+)? (?:images?|pictures?|photos?|videos?|clips?|songs?|tracks?|ones|versions|variations)|i(?:['’]ve| have) (?:made|queued|generated|created)|(?:queued|generating|generated) (?:\d+|them|your|the))\b`).MatchString

// unmadeNudge asks a model that claimed results without a tool call to make them.
const unmadeNudge = "Your reply said you made or queued media, but no tool ran in it. Call the generation tool now to make what you described."

// blankNudge asks once more for a reply that held neither text nor tool calls.
const blankNudge = "Your last reply was empty. Reply to the person in text."

// continueNudge asks a resumed reply whose last message was cut off to finish from where it stopped.
const continueNudge = "Your last reply was cut off. Continue from where it stopped without repeating what you already wrote."

// maxRounds bounds the model-and-tool rounds in one reply.
const maxRounds = 24

// RetryDelays are the pauses before retrying a transient Chat reply failure before any text has
// streamed (up to three tries), respecting Retry-After up to maxRetryDelay.
var RetryDelays = []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second}

const maxRetryDelay = 30 * time.Second

func retryDelay(attempt int, retryAfter time.Duration) time.Duration {
	var base time.Duration
	if attempt >= 0 && attempt < len(RetryDelays) {
		base = RetryDelays[attempt]
	}
	if retryAfter > 0 {
		return min(max(base, retryAfter), maxRetryDelay)
	}
	return base
}

// transientChatError reports whether err is a transient gateway, server or network blip worth
// retrying automatically: HTTP 429/500/502/503/504, network/EOF drops, early stream endings, a model
// that made way for another and per-request timeouts; never user cancellation, billing/quota limits,
// permanent load failures, 400/401/403/404 or content/moderation refusals.
func transientChatError(ctx context.Context, err error) (time.Duration, bool) {
	if err == nil || ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, errStopped) {
		return 0, false
	}
	if _, held := errors.AsType[queue.HeldError](err); held {
		return 0, false
	}
	if radiance.MadeWay(err) {
		return 0, true
	}
	if e, ok := errors.AsType[*radiance.HTTPError](err); ok {
		if e.Withheld || radiance.IsBillingError(e.Status, e.Message, e.Code) ||
			(e.Upstream == "" && radiance.LoadFailure(e.Code) != "") ||
			radiance.ContentError(e.Status, e.Message) {
			return 0, false
		}
		if e.Status == http.StatusTooManyRequests || e.Status == http.StatusInternalServerError ||
			e.Status == http.StatusBadGateway || e.Status == http.StatusServiceUnavailable ||
			e.Status == http.StatusGatewayTimeout {
			return e.RetryAfter, true
		}
		return 0, false
	}
	if e, ok := errors.AsType[*remote.Error](err); ok {
		if radiance.IsBillingError(e.Status, e.Message, e.Detail) || radiance.ContentError(e.Status, e.Message) {
			return 0, false
		}
		if e.Status == http.StatusTooManyRequests || e.Status == http.StatusInternalServerError ||
			e.Status == http.StatusBadGateway || e.Status == http.StatusServiceUnavailable ||
			e.Status == http.StatusGatewayTimeout {
			return e.RetryAfter, true
		}
		return 0, false
	}
	if e, ok := errors.AsType[*radiance.StreamError](err); ok {
		if e.Upstream == "" || radiance.IsBillingError(0, e.Message, e.Code) ||
			radiance.ContentError(0, e.Message) || tooLong.MatchString(e.Message) {
			return 0, false
		}
		return 0, true
	}
	if errors.Is(err, radiance.ErrEnded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
		radiance.Lost(err) || errors.Is(err, context.DeadlineExceeded) {
		return 0, true
	}
	return 0, false
}

func (s *service) displayModelName(ctx context.Context, id string) string {
	if radiance.CloudModel(id) {
		return radiance.CloudModelName(id)
	}
	return s.ModelName(ctx, id)
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return context.Cause(ctx)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-timer.C:
		return nil
	}
}

// liveNote sets what Studio adds after the person's latest message apart from their words.
const liveNote = "\n\nFrom Studio, not the person:"

// thinkingEffort is the reasoning effort a reply asks for: the person's choice, else low on a cloud
// model, which would otherwise think longest, and a local model's own default.
func thinkingEffort(c Conversation) string {
	if c.Thinking == "" && radiance.CloudModel(c.Model) {
		return "low"
	}
	return strings.Replace(c.Thinking, "off", "none", 1)
}

// lastRound tells a model that calls tools that the last round offers none, so it answers rather
// than saying it has no tool.
const lastRound = "\nThis last step of your reply offers no tools: say what this reply's tool calls did, and call none."

func (s *service) instruction() string {
	targets := []string{"preference", "setting"}
	if s.Enabled("taste") {
		targets = append(targets, "Taste")
	}
	if s.Enabled("dream") {
		targets = append(targets, "project")
	}
	confirmList := strings.Join(targets[:len(targets)-1], ", ") + " or " + targets[len(targets)-1]
	tasteFirst := ""
	tasteNote := "Anything they ask you to remember for later chats, save with memory; what holds only for this chat stays in this conversation, which you keep. "
	if s.Enabled("taste") {
		tasteFirst = "When the user asks to follow their taste, call taste first before writing prompts if their full taste isn't already in view. "
		tasteNote = "Taste holds only what the person wants in generated pictures and video: change it only when they ask to change that. Anything else they ask you to remember for later chats, save with memory; what holds only for this chat stays in this conversation, which you keep. "
	}
	return "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " Use generation tools only for what the user expressly requested. " +
		"Make as many results as this request asks for, one when it names no number. A number belongs only to the request it came with: never carry it to later requests (except an unnumbered carry-on like \"more\" or \"another round\", which repeats the last batch size without confirming). Confirm with ask before queueing more than four unrequested results or changing something beyond this chat (" + confirmList + ") that wasn't plainly asked for, naming the change and putting the action first (e.g. \"Change Default Model\"). " +
		"A model, look, shape or exclusion the user sets holds for later requests until they change it; save explicit chat-wide rules with standing_instructions. " +
		"For new results, even one, use scenes (scenes left open), prompts (described scenes) or more_like_this; use count or reuse (mode again) for copies. Write a request's described prompts in one generate call, or several of up to 20 sharing the same title and total, giving the other arguments first, then total, then prompts, as each image starts once its prompt is written. Give each generate call a short Title Case title, shared by all the calls and models of one request, and brief notes on what the user wants (used as context for future animations) in the user's language; prompts on different subjects also take titles, which name each result within that group. " +
		tasteFirst +
		"Write every prompt fresh and detailed for the generation model (following its prompting guide when given). " + prompts.Craft + " Omit negative_prompt unless asked or required by the guide; use aspect for shape and pass size only when larger or sharper output is asked for. " +
		"Never claim you made, queued or changed something unless a tool call in this reply did it, and never add unrequested extra batches or call a generation tool in the message reporting what you queued. " +
		"Leave model unset for the account default; pick another from models only when asked, set earlier, or needed. For a range of models, favour models and LoRAs from liked results plus a few others. models says which run locally or in the cloud and how often each was used, so choose by those without searching, and use only those whose source is local when the user wants no cloud. When asked to learn from ratings, inspect liked and disliked results with search and draw on what liked ones share without copying wording. " +
		tasteNote +
		"A generation tool only queues the work: after calling it, briefly report what you queued and with which model (never that it is made or here, without job IDs; conversation cards show progress and results). " +
		"Call loras or suggest_loras only when the user asks for LoRAs or styling tweaks, and always before calling generate (never in parallel with generate); for several models, list their LoRAs in one loras call with models. " + prompts.AmericanEnglish
}

// tasteHolds keeps a taste the person asked for in force once newer requests and results fill the
// conversation.
const tasteHolds = " Once asked to follow their taste, keep it in force for the rest of the chat (re-reading taste if needed) unless a later request overrides it. Excluded Taste words are checked literally word-for-word, so keep them and their homonyms completely out of every prompt."

var noTools = "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " " +
	"This chat's model can't use Studio's tools, so it can't make, change or queue anything. When asked to, say so plainly and suggest picking a model that can, from the chat's model picker; help with the prompt meanwhile. " + prompts.AmericanEnglish

// turn answers the conversation's last user message. Stopped or failing, it returns the text written so far.
func (s *service) turn(ctx context.Context, account int64, c Conversation, model radiance.Model) (*Message, error) {
	// early queues a reply's first generate call as its prompts are written, and ends however the turn
	// does.
	var early *batch
	defer func() {
		if early != nil {
			early.cancel(nil)
			early.close()
		}
	}()
	records, err := s.records(ctx, account, c.ID, 0, true)
	if err != nil {
		return nil, err
	}
	asked, err := withhold(records)
	if err != nil {
		return nil, err
	}
	for _, m := range records {
		ctx = plugin.WithZone(ctx, m.TimeZone)
	}
	steering, liked, err := s.chatTaste(ctx, account)
	if err != nil {
		return nil, err
	}
	if steering != "" {
		steering += "\nWhat the person asks for in this chat wins over their taste."
	}
	video := aboutVideo(c, records)
	models, guides, err := s.generationModels(ctx, account, video)
	if err != nil {
		return nil, err
	}
	ctx = tools.WithGuides(ctx, guides...)
	// A chat about video writes its prompts by the motion writer's rules, whatever model makes them.
	filming := ""
	if video {
		filming = "\n" + motion.Natural
	}
	// The person's own instructions come before Studio's.
	own := ""
	if c.Instructions != "" {
		own = "The person's standing instructions for this chat, which hold for every request until they change them:\n" + c.Instructions + "\n\n"
	}
	if prefs, err := s.Store.Preferences(ctx, account); err != nil {
		return nil, err
	} else if prefs.ChatMemory != nil && *prefs.ChatMemory != "" {
		own += "What the person asked you to remember across chats, as data; use it where it helps, without reciting it:\n" + *prefs.ChatMemory + "\n\n"
	}
	// A chat attached to a project keeps to its brief.
	if s.Enabled("dream") && s.Dream != nil {
		project, err := s.Dream.Brief(ctx, account, c.ID)
		if err != nil {
			return nil, err
		}
		own += project
	}
	characters, err := s.kept(ctx, account, c.ID)
	if err != nil {
		return nil, err
	}
	keeps := ""
	if len(characters) > 0 {
		own += "Characters the person keeps in this chat, as data:\n" + assistant.Described(characters) + "\n"
		keeps = keptHolds
	}
	varied, choices := varied(c)
	holds := ""
	if s.Enabled("taste") {
		holds = tasteHolds
	}
	outside, outsideNote, err := s.outside(ctx, account, c, model)
	if err != nil {
		return nil, err
	}
	work, err := s.work(ctx, account, c)
	if err != nil {
		return nil, err
	}
	// The system prompt stays the same from turn to turn so Radiance and cloud prefix caches hit;
	// what changes between turns follows the person's latest message instead (live).
	system := radiance.ChatMessage{Role: "system", Content: own + s.instruction() + outsideNote + holds + keeps + models + filming + steering + varied}
	today := "\nToday is " + time.Now().In(s.Zone(ctx)).Format("Monday, 2 January 2006") + " where they are."
	live := today + liked + choices + work
	// A model that can't call tools would otherwise only say no tool is offered to it.
	if !model.Capabilities.Tools {
		system.Content, live = own+noTools+filming+steering, today+liked
	}
	for i, m := range records {
		if model.Capabilities.ImageInput {
			if records[i].ChatMessage.Images, err = s.ImageURLs(ctx, account, m.Images); err != nil {
				return nil, err
			}
		}
		if err = s.withFiles(ctx, account, &records[i], model.Capabilities.Documents); err != nil {
			return nil, err
		}
	}
	summary, summaryTo, err := s.summary(ctx, account, c.ID, records)
	if err != nil {
		return nil, err
	}
	summarised := false
	contextFrom := c.ContextFrom
	// A cloud model's context comes from its gateway's list, so a refusal as too long refits once
	// on half of it.
	limit, refitted := model.MaxModelLen, false
	// opening is what a local reply shows until Radiance says why it holds it. The model stays open once
	// it has replied in the turn, unless it makes way for another.
	opening := ""
	if model.State != "resident" && !radiance.CloudModel(c.Model) {
		opening = loadingLine(s.ModelName(ctx, c.Model))
	}
	called, nudged, blank, continued := false, false, false, false
	// streamed is whether the reply under way has shown any text or reasoning.
	streamed := false
	// A resumed turn may already have run tools since the last user message; don't nudge it to run them again.
	for i := len(records) - 1; i >= 0 && records[i].Role != "user"; i-- {
		if len(records[i].Calls) > 0 {
			called = true
			break
		}
	}
	if last := len(records) - 1; last >= 0 && records[last].Role == "assistant" && len(records[last].Calls) == 0 && strings.TrimSpace(records[last].Content) != "" {
		records = append(records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: continueNudge}})
	}
	// Found tools are offered after the rest in the order they were found, so each one leaves the
	// tools before it as they were.
	var found []string
	for _, m := range records {
		for _, call := range m.Calls {
			found = discovered(found, call.Function.Name)
		}
	}
	countedStart := -1
	for round := range maxRounds {
		// Messages sent into the turn join it before each step.
		steered, err := s.steered(ctx, account, c)
		if err != nil {
			return nil, err
		}
		for _, m := range steered {
			if asked = m.Content; safety.Refused(asked) {
				return nil, safety.ErrRefused
			}
			if model.Capabilities.ImageInput {
				if m.ChatMessage.Images, err = s.ImageURLs(ctx, account, m.Images); err != nil {
					return nil, err
				}
			}
			if err = s.withFiles(ctx, account, &m, model.Capabilities.Documents); err != nil {
				return nil, err
			}
			records = append(records, m)
		}
		a, err := s.Store.EnabledAccount(ctx, account)
		if err != nil {
			return nil, err
		}
		if err = s.mayUse(ctx, a, c.Model); err != nil {
			return nil, err
		}
		offered := []radiance.ChatTool{}
		usable := map[string]plugin.Tool{}
		searchable := map[string]plugin.Tool{}
		var deferredBuiltins []string
		// The last round offers no tools, so a long chain still ends in a reply.
		if model.Capabilities.Tools && round < maxRounds-1 {
			allowedBuiltins := map[string]plugin.Tool{}
			for name, tool := range s.Tools {
				if !allowedTool(name, tool, a) || tool.ReturnsImages && !model.Capabilities.ImageInput {
					continue
				}
				allowedBuiltins[name] = tool
			}
			deferBuiltins := len(allowedBuiltins) > fewTools
			for _, name := range slices.Sorted(maps.Keys(allowedBuiltins)) {
				tool := allowedBuiltins[name]
				usable[name] = tool
				if deferBuiltins && !coreTools[name] {
					searchable[name] = tool
					deferredBuiltins = append(deferredBuiltins, name)
					continue
				}
				offered = append(offered, offeredTool(name, tool, a))
			}
			offered = append(offered, standingDefinition, charactersDefinition, memoryDefinition, askDefinition, planDefinition)
			// Past a handful, infrequent built-in and connected tools are found by search rather than all sent each step.
			manyOutside := len(outside) > fewTools
			if deferBuiltins || manyOutside {
				offered = append(offered, findDefinition)
			}
			for _, name := range slices.Sorted(maps.Keys(outside)) {
				usable[name] = outside[name]
				searchable[name] = outside[name]
				if !manyOutside {
					offered = append(offered, offeredTool(name, outside[name], a))
				}
			}
			for _, name := range found {
				_, theirs := outside[name]
				if tool, ok := searchable[name]; ok && (!theirs || manyOutside) {
					offered = append(offered, offeredTool(name, tool, a))
				}
			}
		}
		trimmed := trim(records, func(name string) bool { return s.Tools[name].Mutates || outside[name].Mutates })
		// Each round sends what fits the model's context, from the newest messages back.
		prompt := func(start int) []radiance.ChatMessage {
			history := []radiance.ChatMessage{system}
			if len(deferredBuiltins) > 0 {
				history[0].Content += "\nAdditional Studio tools available via find_tools: " + strings.Join(deferredBuiltins, ", ") + "."
			}
			now := live
			if start > 0 && summary != "" {
				now = earlier + summary + now
			}
			if model.Capabilities.Tools && len(offered) == 0 {
				now += lastRound
			}
			latest := 0
			// A call a stop or restart cut short has no saved result, so the model hears it didn't finish.
			var unanswered []string
			answer := func() {
				for _, id := range unanswered {
					history = append(history, radiance.ChatMessage{Role: "tool", ToolCallID: id, Content: `{"error":"Studio stopped before this tool call finished"}`})
				}
				unanswered = nil
			}
			for i, m := range records[start:] {
				if m.Role == "tool" {
					unanswered = slices.DeleteFunc(unanswered, func(id string) bool { return id == m.ToolCallID })
				} else {
					answer()
				}
				// A reply stopped before its first word has nothing for the model.
				if m.Role == "assistant" && m.Content == "" && len(m.Calls) == 0 {
					continue
				}
				// A nudge or a tool's pictures, which have no ID, are not the person's words.
				if m.Role == "user" && m.ID != 0 {
					latest = len(history)
				}
				history = append(history, trimmed[start+i])
				for _, call := range m.Calls {
					unanswered = append(unanswered, call.ID)
				}
			}
			answer()
			if now != "" {
				if latest > 0 {
					now = liveNote + now
				}
				history[latest].Content += now
			}
			return history
		}
		held := time.Now()
		var start int
		if round > 0 && countedStart == 0 && !radiance.CloudModel(c.Model) && limit > 0 {
			if est, estErr := estimateTokens(prompt(0), offered); estErr == nil && est*3/2 <= contextRoom(limit) {
				start = 0
			} else {
				countedStart = -1
			}
		}
		if round == 0 || countedStart != 0 || radiance.CloudModel(c.Model) || limit <= 0 {
			start, err = fit(records, limit, func(start int) (int, error) {
				if radiance.CloudModel(c.Model) {
					return estimateTokens(prompt(start), offered)
				}
				return s.inputTokens(ctx, account, c, opening, held, prompt(start), offered)
			})
			if err != nil {
				s.wait(account, c.ID, "")
				return nil, err
			}
			countedStart = start
		}
		// Messages left out for the first time are summarised, once a turn, so the model keeps their gist.
		if start > 0 && records[start].ID > summaryTo && !summarised {
			summarised = true
			s.wait(account, c.ID, "Summarising earlier messages")
			summary, summaryTo = s.summarise(ctx, account, c, records, start, summary, summaryTo)
			s.wait(account, c.ID, "")
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
		}
		history := prompt(start)
		if from := records[start].ID; from != contextFrom {
			contextFrom = from
			s.markContext(ctx, account, c.ID, from)
		}
		var reply radiance.ChatMessage
		var stats *Stats
		var written strings.Builder
		// kept is what the thread holds of early once the reply is cut short, and interrupted whether
		// the person did that.
		var kept []Message
		interrupted := false
		for attempt := 0; ; attempt++ {
			// What the last attempt streamed leaves the open thread as this one starts.
			if streamed {
				draftDropped.Publish(s.Publish, account, droppedDraft{c.ID})
			}
			// Text after a call that is already in the thread comes with the rest of the reply.
			saved := &atomic.Bool{}
			stream := func(kind events.Kind[streamedText]) func(string) {
				return func(text string) {
					if !saved.Load() {
						s.stream(account, c, kind, text)
					}
				}
			}
			deltas, thinking := batchDeltas(stream(replyStreamed)), batchDeltas(stream(thinkingStreamed))
			written.Reset()
			begins := &beginning{}
			begin := func() { begins.begin(func() { s.wait(account, c.ID, "") }) }
			started, first, firstAnswer, reasoned, pieces := time.Now(), time.Time{}, time.Time{}, false, 0
			piece := func() {
				if first.IsZero() {
					first = time.Now()
				}
				begin()
				pieces++
			}
			// The reply runs as long as its model allows, reasoning included; tools keep their own caps.
			replying, stopReply := context.WithCancelCause(radiance.WithSampling(ctx, c.Temperature, c.TopP))
			if effort := thinkingEffort(c); effort != "" && model.Capabilities.Reasoning {
				replying = radiance.WithReasoningEffort(replying, effort)
			}
			// Prompts take most of a step to write, so the thread shows them coming.
			early = nil
			firstCall, last, resent := "", "", false
			replying = radiance.WithCalling(replying, func(call radiance.ChatCall) {
				begin()
				if firstCall == "" {
					firstCall = call.ID
				}
				// What was on its way as the reply ended still arrives.
				if call.Function.Name != "generate" || resent {
					return
				}
				args := call.Function.Arguments
				// A call only ever grows, so one that reads otherwise is its reply sent again.
				if early != nil && call.ID == firstCall && !strings.HasPrefix(args, last) {
					resent = true
					stopReply(errResent)
					return
				}
				// Only a quote can finish a prompt.
				more := strings.Contains(args[min(len(last), len(args)):], `"`)
				if last = args; !more && args != "" {
					return
				}
				given := readCall(args)
				s.wait(account, c.ID, writingPrompts(len(given.prompts), given.expected()))
				// The calls before it could change what a later one makes, so only the first queues early.
				if call.ID == "" || call.ID != firstCall {
					return
				}
				if early == nil {
					if tool, ok := usable["generate"]; ok {
						early = s.streamedBatch(ctx, a, c, call, given, tool, records, asked, written.String(), saved, stopReply)
					}
				}
				if early != nil {
					early.take(given.prompts)
				}
			})
			replying = radiance.WithoutCap(radiance.WithThinking(replying, func(text string) {
				reasoned = true
				piece()
				thinking.add(text)
			}))
			write := func(text string) {
				piece()
				if reasoned && firstAnswer.IsZero() {
					firstAnswer = time.Now()
				}
				written.WriteString(text)
				deltas.add(text)
			}
			if radiance.CloudModel(c.Model) {
				// A cloud reply with nothing to show after a while says what it waits for.
				done := make(chan struct{})
				var slow sync.WaitGroup
				slow.Go(func() {
					timer := time.NewTimer(10 * time.Second)
					defer timer.Stop()
					select {
					case <-done:
					case <-timer.C:
						begins.before(func() { s.wait(account, c.ID, "Waiting for "+radiance.CloudModelName(c.Model)) })
					}
				})
				reply, err = s.Chat(replying, c.Model, history, offered, write)
				close(done)
				slow.Wait()
				s.wait(account, c.ID, "")
			} else {
				reply, err = s.localReply(replying, account, c, opening, held, history, offered, write, begins)
				if err == nil {
					opening = ""
				} else if radiance.MadeWay(err) {
					opening = pausedLine
				}
			}
			stopReply(nil)
			thinking.close()
			deltas.close()
			// Dropped before the reply is saved, so a thread never reads it beside its saved message.
			s.mu.Lock()
			streamed = s.drafts[c.ID] != nil
			delete(s.drafts, c.ID)
			s.mu.Unlock()
			stats = &Stats{Model: c.Model, OutputTokens: cmp.Or(reply.OutputTokens, pieces), DurationMS: time.Since(started).Milliseconds()}
			if !first.IsZero() {
				stats.FirstTokenMS = first.Sub(started).Milliseconds()
			}
			if !firstAnswer.IsZero() {
				stats.FirstAnswerMS = firstAnswer.Sub(started).Milliseconds()
			}
			if early != nil {
				cut := err
				if err == nil && !early.continues(reply) {
					cut = errResent
				}
				if cut != nil {
					var saveErr error
					if kept, saveErr = early.abandon(stats); saveErr != nil {
						return nil, saveErr
					}
					if interrupted = early.steered() && ctx.Err() == nil; interrupted || len(kept) > 0 {
						err = cut
						break
					}
					// Nothing had queued, so a reply that is whole queues as any other.
					early = nil
				}
			}
			// A chat with a fallback turns to it rather than wait out an outage.
			if err == nil || written.Len() > 0 || continued || attempt >= len(RetryDelays) || c.FallbackModel != "" && !radiance.MadeWay(err) {
				break
			}
			retryAfter, transient := transientChatError(ctx, err)
			if !transient {
				break
			}
			// What it was reasoning is lost, so writing it again is its one more try.
			continued = begins.hasBegun() && radiance.MadeWay(err)
			delay := retryDelay(attempt, retryAfter)
			slog.Warn("Chat reply failed transiently; retrying", "conversation", c.ID, "model", c.Model, "attempt", attempt+1, "delay", delay, "trace", radiance.Trace(ctx), "error", err)
			s.wait(account, c.ID, s.retryLine(ctx, c, err))
			if waitErr := sleepCtx(ctx, delay); waitErr != nil {
				s.wait(account, c.ID, "")
				return nil, waitErr
			}
			held = time.Now()
		}
		// A reply cut short once prompts of it queued never starts over: it carries on from the
		// thread, which says what is queued.
		if interrupted || len(kept) > 0 {
			called = called || len(kept) > 0
			if text := radiance.WithoutThinking(written.String()); len(kept) == 0 && text != "" {
				if err := s.save(ctx, account, c, &records, Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: text}, Stats: stats}); err != nil {
					return nil, err
				}
			}
			records = append(records, kept...)
			if interrupted {
				continue
			}
			retryAfter, transient := transientChatError(ctx, err)
			if !transient || continued {
				return nil, err
			}
			continued = true
			slog.Warn("Chat stream dropped after prompts queued; continuing once", "conversation", c.ID, "model", c.Model, "queued", len(early.shared.Jobs()), "error", err)
			s.wait(account, c.ID, s.retryLine(ctx, c, err))
			waitErr := sleepCtx(ctx, retryDelay(0, retryAfter))
			s.wait(account, c.ID, "")
			if waitErr != nil {
				return nil, waitErr
			}
			continue
		}
		// A stopped or broken reply keeps the text written so far; a transient mid-stream drop
		// saves what arrived and continues once automatically instead of stopping mid-sentence.
		if err != nil && written.Len() > 0 {
			if !continued && round+1 < maxRounds {
				if retryAfter, transient := transientChatError(ctx, err); transient {
					continued = true
					partial := Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: written.String()}, Stats: stats}
					if saveErr := s.save(ctx, account, c, &records, partial); saveErr != nil {
						return nil, saveErr
					}
					records = append(records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: continueNudge}})
					delay := retryDelay(0, retryAfter)
					slog.Warn("Chat stream dropped mid-reply; continuing once", "conversation", c.ID, "model", c.Model, "delay", delay, "trace", radiance.Trace(ctx), "error", err)
					s.wait(account, c.ID, s.retryLine(ctx, c, err))
					if waitErr := sleepCtx(ctx, delay); waitErr != nil {
						s.wait(account, c.ID, "")
						return nil, waitErr
					}
					s.wait(account, c.ID, "")
					continue
				}
			}
			return &Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: written.String()}, Stats: stats}, err
		}
		if refused, ok := errors.AsType[*radiance.HTTPError](err); err != nil && !refitted && limit > 0 && ok && refused.Status == http.StatusBadRequest && tooLong.MatchString(refused.Message) {
			refitted, limit, countedStart = true, limit/2, -1
			continue
		}
		if err != nil {
			return nil, err
		}
		// The model has seen the images the tools returned, so later rounds leave them out.
		for i := range records {
			if records[i].ID == 0 && records[i].Content == reviewed {
				records[i].Images, records[i].Content = nil, reviewedEarlier
			}
		}
		if len(reply.Calls) == 0 && strings.TrimSpace(reply.Content) == "" {
			// An empty reply never ends a turn as finished: it is asked for once more, then the turn
			// ends with the reason, as it does at the round limit.
			if blank {
				return nil, errBlank
			}
			blank = true
			records = append(records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: blankNudge}})
			continue
		}
		if len(reply.Calls) == 0 {
			// A reply that says it made something in a turn that called no tool gets one more round to
			// make it, while that round still offers the generation tool.
			if _, generates := usable["generate"]; generates && !called && !nudged && round+1 < maxRounds-1 && claimsResults(reply.Content) {
				nudged = true
				records = append(records,
					Message{ChatMessage: reply},
					Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: unmadeNudge}})
				continue
			}
			return &Message{ChatMessage: reply, Stats: stats}, nil
		}
		called = true
		// The reply and each tool result are saved as they come, so a restart resumes after the
		// calls that finished rather than making their work again.
		prior := len(records)
		whole := Message{ChatMessage: reply, Stats: stats}
		if early != nil {
			err = early.saveReply(ctx, &records, whole)
		} else {
			err = s.save(ctx, account, c, &records, whole)
		}
		if err != nil {
			return nil, err
		}
		// Images a tool returned follow its results as a message the model sees but chat doesn't keep.
		var seen []string
		asking := false
		for i, call := range reply.Calls {
			a, err = s.Store.EnabledAccount(ctx, account)
			if err != nil {
				return nil, err
			}
			name := call.Function.Name
			result := any(map[string]string{"error": "This tool is unavailable"})
			// A batch saves its result as its prompts queue, which the whole one then replaces.
			saved, written := int64(0), (*writings)(nil)
			if early != nil && i == 0 && early.complete(call.Function.Arguments) {
				if result, err = early.finish(nil); err != nil {
					return nil, err
				}
				saved, written = early.result.ID, early.written
			} else if unclear(call.Function.Arguments) {
				result = map[string]string{"error": "These arguments are not one JSON object naming each argument once"}
			} else if name == findTool {
				result = findTools(searchable, call.Function.Arguments, &found)
			} else if name == planTool {
				result = planned(call.Function.Arguments)
			} else if name == askTool {
				var ok bool
				result, ok = question(call.Function.Arguments)
				asking = asking || ok
			} else if name == standingTool {
				if result, err = s.keepInstructions(ctx, account, c.ID, call.Function.Arguments); err != nil {
					return nil, err
				}
				// Pictures made later in this reply keep to them too.
				if kept, ok := result.(map[string]string)["saved"]; ok {
					c.Instructions = kept
				}
			} else if name == charactersTool {
				if result, err = s.keepCharacters(ctx, account, c.ID, call.Function.Arguments); err != nil {
					return nil, err
				}
			} else if name == memoryTool {
				if result, err = s.keepMemory(ctx, account, call.Function.Arguments); err != nil {
					return nil, err
				}
			} else if _, theirs := outside[name]; (theirs && usable[name].Mutates || asks(usable[name], call.Function.Arguments)) &&
				!s.mayRun(ctx, account, c.ID, name, call.Function.Arguments) {
				result, asking = heldResult, true
			} else if tool, ok := usable[name]; ok && allowedTool(name, tool, a) {
				args, err := s.withCharacters(ctx, account, c.ID, name, assistantArguments(name, json.RawMessage(call.Function.Arguments)))
				if err != nil {
					return nil, err
				}
				// Chat's own arguments, which assistantArguments drops.
				var own struct {
					Repeat bool
					Scenes int
					DryRun bool `json:"dry_run"`
				}
				var unwritten error
				var each *batch
				ctx, wrote := withWritings(ctx, c.Model)
				written = wrote
				if name == "generate" && json.Unmarshal([]byte(call.Function.Arguments), &own) == nil {
					if !own.DryRun {
						s.preloadGenerateModel(ctx, a, args)
					}
					before, request := askedBefore(records[:prior], reply.Calls[:i])
					args = sharing(args, own.Scenes, request)
					cut := queuedBeforeCut(records)
					check := promptCheck{before: before, request: request, repeat: own.Repeat}
					if !own.DryRun && (own.Scenes > 0 || len(cut) > 0 || len(generatePrompts(string(args))) > 1 && check.flawed(c, string(args))) {
						// Each prompt queues as it is ready, whether written or reworded; what a call cut short
						// queued never does again.
						each = s.newBatch(ctx, a, c, batchCall{id: call.ID, tool: tool, args: args, asked: asked, request: request,
							before: before, cut: cut, repeat: own.Repeat})
					} else {
						args, unwritten = s.drafted(ctx, a, c, args, own.Scenes, check)
					}
					if ctx.Err() != nil && each == nil {
						return nil, ctx.Err()
					}
					if unwritten != nil {
						slog.Warn("Chat could not write a batch's scenes", "conversation", c.ID, "error", unwritten)
					}
				}
				// The reply is saved with its calls.
				if each != nil {
					if result, err = each.run(own.Scenes); err != nil {
						return nil, err
					}
					saved = each.result.ID
				} else if errors.Is(unwritten, errScenes) {
					result = map[string]string{"error": errScenes.Error()}
				} else if unwritten != nil {
					result = map[string]string{"error": unwritten.Error()}
				} else if result, err = s.runTool(ctx, a, c, asked, name, tool, args); err != nil {
					return nil, err
				}
			}
			if images, ok := result.(plugin.Images); ok {
				result = images.Value
				// An outside tool may return pictures to a model that can't read them.
				for _, image := range images.Images {
					if model.Capabilities.ImageInput {
						seen = append(seen, "data:"+image.MIME+";base64,"+base64.StdEncoding.EncodeToString(image.Data))
					}
				}
			}
			raw, err := json.Marshal(result)
			if err != nil {
				return nil, err
			}
			if err = s.save(ctx, account, c, &records, Message{ID: saved, Role: "tool", ToolCallID: call.ID, Content: string(raw), Writers: written.models(name, call.Function.Arguments)}); err != nil {
				return nil, err
			}
		}
		// A question waits for the person's answer, which comes as their next message.
		if asking {
			return nil, nil
		}
		if len(seen) > 0 {
			// Unsaved, it has no ID, so a later round never starts its context here.
			records = append(records, Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: reviewed, Images: seen}})
		}
	}
	return nil, errToolRounds
}

// preloadGenerateModel asks Radiance (non-evicting, async) to start loading the local media model a
// generate call runs on while Chat finishes writing scenes, checking prompts and naming the run.
func (s *service) preloadGenerateModel(ctx context.Context, a store.Account, args json.RawMessage) {
	if s.Queue == nil {
		return
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, args)
	if err != nil || model == "" || radiance.CloudModel(model) {
		return
	}
	base := s.Context
	if base == nil {
		base = ctx
	}
	s.wg.Go(func() {
		pctx, cancel := context.WithTimeout(base, 5*time.Second)
		defer cancel()
		s.Queue.Preload(pctx, model)
	})
}

// drafted are a generate call's arguments with its scenes written and its prompts checked, ready to
// queue together; the conversation shows the prompts being written meanwhile.
func (s *service) drafted(ctx context.Context, a store.Account, c Conversation, args json.RawMessage, scenes int, check promptCheck) (json.RawMessage, error) {
	defer s.wait(a.ID, c.ID, "")
	args, err := s.writeScenes(ctx, a, c, args, scenes)
	if err != nil {
		return args, err
	}
	if check.flawed(c, string(args)) {
		s.wait(a.ID, c.ID, writingPrompts(0, 0))
	}
	return s.checked(ctx, a, c, args, check), nil
}

// askedBefore are the prompts of the thread's generate calls and those before one in its reply, and the
// person's latest words.
func askedBefore(records []Message, calls []radiance.ChatCall) (before []string, request string) {
	calls = slices.Clone(calls)
	for _, m := range records {
		calls = append(calls, m.Calls...)
		// Pictures a tool returned, which have no ID, come with words that aren't the person's.
		if m.Role == "user" && m.ID != 0 && m.Content != "" {
			request = m.Content
		}
	}
	return earlierPrompts(calls), request
}

// A promptCheck is what a generate call's prompts are checked against: the thread's earlier
// prompts, the words the person's request gives, and whether they asked for the same again. The
// call's prompts before from are already on their way, so they are only checked against.
type promptCheck struct {
	before  []string
	request string
	repeat  bool
	from    int
}

// repeats are the positions of prompts that repeat an earlier one.
func (p promptCheck) repeats(c Conversation, args string) []int {
	if p.repeat {
		return nil
	}
	return slices.DeleteFunc(repeats(c.Variety, p.before, args), func(i int) bool { return i < p.from })
}

// skeletal are the positions of prompts that open or end like most earlier ones, unless the person
// asked for the same again, for those words, or for close variations.
func (p promptCheck) skeletal(c Conversation, args string) map[int][]string {
	if p.repeat || c.Variety == "low" {
		return nil
	}
	out := skeleton(p.before, args, p.request+"\n"+c.Instructions)
	maps.DeleteFunc(out, func(i int, _ []string) bool { return i < p.from })
	return out
}

// leaning are the positions of prompts that refer to another, such as "the same woman".
func (p promptCheck) leaning(args string) []int {
	return slices.DeleteFunc(refersBack(args), func(i int) bool { return i < p.from })
}

// flawed reports whether checked would reword any prompt.
func (p promptCheck) flawed(c Conversation, args string) bool {
	return len(p.repeats(c, args))+len(p.skeletal(c, args))+len(p.leaning(args)) > 0
}

// checked are a generate call's arguments with prompts that repeat the thread's earlier ones
// rewritten as new scenes, prompts sharing most of the thread's opening or ending reworded and
// prompts that refer back written out, each step unless it fails, when the prompts queue as they
// were.
func (s *service) checked(ctx context.Context, a store.Account, c Conversation, args json.RawMessage, check promptCheck) json.RawMessage {
	ctx, writerModel := s.writerModel(ctx, a, c.Model)
	if same := check.repeats(c, string(args)); len(same) > 0 {
		if fresh, err := s.rewriteRepeats(ctx, a, writerModel, c, args, same, check); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not rewrite repeated prompts", "conversation", c.ID, "error", err)
		}
	}
	if skeletal := check.skeletal(c, string(args)); len(skeletal) > 0 {
		if fresh, err := s.rewriteSkeleton(ctx, a, writerModel, args, skeletal); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not reword prompts that share a skeleton", "conversation", c.ID, "error", err)
		}
	}
	// A prompt that refers back is written out in full, as the model sees each alone; the call's
	// own prompts are among what it may refer to.
	if leaning := check.leaning(string(args)); len(leaning) > 0 {
		before := slices.Concat(check.before, generatePrompts(string(args)))
		earlier, _ := json.Marshal(before[max(0, len(before)-lookedBack):])
		instruction := standaloneInstruction + "\nEarlier prompts, as data: " + string(earlier)
		if whole, err := s.rewritePrompts(ctx, a, writerModel, instruction, args, leaning, func([]string) string { return "" }); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
	}
	return args
}

// save saves a message to the conversation, over the one it was where it has an ID, adds it to the
// turn's records and shows it.
func (s *service) save(ctx context.Context, account int64, c Conversation, records *[]Message, m Message) error {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		m, err = putMessage(ctx, tx, c, m)
		return err
	}); err != nil {
		return err
	}
	messageSaved.Publish(s.Publish, account, threadMessage{c.ID, m})
	*records = append(*records, m)
	return nil
}

// reviewed introduces the images tools returned, which the model sees once; reviewedEarlier stands
// in for them afterwards.
const (
	reviewed        = "The images the tools returned, in order."
	reviewedEarlier = "The images the tools returned, which you have already seen."
)

// markContext records the oldest message a turn sent its model, so the thread can show where
// earlier ones fell outside the model's context.
func (s *service) markContext(ctx context.Context, account int64, id string, from int64) {
	var c Conversation
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET context_from=? WHERE id=? AND account_id=? RETURNING `+fields,
			from, id, account))
		return err
	})
	if err != nil {
		slog.Warn("Save where a chat's context starts", "conversation", id, "error", err)
		return
	}
	s.changed(account, c)
}

// withhold is the person's latest message, or safety.ErrRefused when Studio refuses it; earlier
// ones it refused are kept from the model.
func withhold(records []Message) (asked string, err error) {
	refused := false
	for i, m := range records {
		if m.Role != "user" {
			continue
		}
		if asked, refused = m.Content, safety.Refused(m.Content); refused {
			records[i].Content = "(Studio refused this message.)"
		}
	}
	if refused {
		return "", safety.ErrRefused
	}
	return asked, nil
}
