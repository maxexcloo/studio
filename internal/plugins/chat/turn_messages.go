package chat

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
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
	s.sweepFiles(ctx)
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
