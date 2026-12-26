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

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// start answers a new message, on another model when the form names one, such as when the
// conversation's model is gone. While a reply runs, the message waits for it to end or, with steer,
// for its next step.
func (s *service) start(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var form struct {
		Content string
		Images  []int64 `json:"images,omitempty"`
		Files   []int64 `json:"files,omitempty"`
		Model   string  `json:"model,omitempty"`
		Steer   bool    `json:"steer,omitempty"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	user, err := s.userMessage(ctx, a.ID, form.Content, form.Images, form.Files)
	if !respond(w, err) {
		return
	}
	s.Queue.Attend()
	id := r.PathValue("id")
	// A sent message is no longer the conversation's unsent one.
	sent := func(c Conversation) {
		if err := s.saveUnsent(ctx, a.ID, c.ID, ""); err != nil {
			slog.Warn("Clear a chat's unsent message", "conversation", c.ID, "error", err)
		}
		plugin.JSON(w, 202, c)
	}
	// Each try either starts a turn or queues behind a running one; a turn ending in between retries.
	for range 3 {
		var c Conversation
		c, err = s.begin(ctx, a, id, form.Model, radiance.Loading(ctx), func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
			return nil, []Message{user}, nil
		})
		if !errors.Is(err, errRunning) {
			if respond(w, err) {
				sent(c)
			}
			return
		}
		queued := user
		queued.Queue = "next"
		if form.Steer {
			queued.Queue = "steer"
		}
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE account_id=? AND id=? AND status='running'", a.ID, id))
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
		if respond(w, err) {
			s.Publish(a.ID, "message", map[string]any{"conversationId": c.ID, "message": queued})
			sent(c)
		}
		return
	}
	respond(w, err)
}

// steer sends a queued message into the running turn at its next step, or starts a turn with it
// when none is running.
func (s *service) steer(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	id, ok := plugin.PathID(w, r, "messageId", "message")
	if !ok {
		return
	}
	c, err := s.lookup(ctx, a.ID, r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	for range 3 {
		var m Message
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			m, err = scanMessage(tx.QueryRowContext(ctx, `UPDATE chat_messages SET queue='steer' WHERE conversation_id=?1 AND id=?2 AND queue<>''
				AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND status='running') RETURNING `+messageFields, c.ID, id))
			return err
		})
		if err == nil {
			s.Publish(a.ID, "message", map[string]any{"conversationId": c.ID, "message": m})
			plugin.JSON(w, 202, c)
			return
		}
		if !errors.Is(err, sql.ErrNoRows) {
			break
		}
		c, err = s.send(ctx, a, c.ID, id, radiance.Loading(ctx))
		if !errors.Is(err, errRunning) {
			break
		}
	}
	if respond(w, err) {
		plugin.JSON(w, 202, c)
	}
}

// send starts a turn with a queued message, moving it to the end of the conversation.
func (s *service) send(ctx context.Context, a store.Account, conversation string, id int64, loading func(string)) (Conversation, error) {
	c, err := s.begin(ctx, a, conversation, "", loading, func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		m, err := scanMessage(tx.QueryRowContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=? AND id=? AND queue<>'' RETURNING "+messageFields, c.ID, id))
		if errors.Is(err, sql.ErrNoRows) {
			err = errInput
		}
		m.Queue = ""
		return nil, []Message{m}, err
	})
	if err == nil {
		s.Publish(a.ID, "messages.deleted", map[string]any{"conversationId": c.ID, "ids": []int64{id}})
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
	if err != nil && !errors.Is(err, sql.ErrNoRows) && !errors.Is(err, errRunning) && !errors.Is(err, errStopping) {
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
	s.Publish(account, "messages.deleted", map[string]any{"conversationId": c.ID, "ids": removed})
	for _, m := range saved {
		s.Publish(account, "message", map[string]any{"conversationId": c.ID, "message": m})
	}
	return saved, nil
}

// resend answers an edited user message as a new version beside it, which the thread then follows,
// on another model when the form names one.
func (s *service) resend(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "messageId", "message")
	if !ok {
		return
	}
	var form struct {
		Content string
		Images  []int64 `json:"images,omitempty"`
		Files   []int64 `json:"files,omitempty"`
		Model   string  `json:"model,omitempty"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	user, err := s.userMessage(r.Context(), a.ID, form.Content, form.Images, form.Files)
	if !respond(w, err) {
		return
	}
	s.run(w, r, a, form.Model, func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		var role string
		var before int64
		err := tx.QueryRowContext(ctx, branch+`SELECT role,parent FROM chat_messages WHERE conversation_id=?1 AND id=?2 AND id IN branch`,
			c.ID, id).Scan(&role, &before)
		if errors.Is(err, sql.ErrNoRows) || err == nil && role != "user" {
			err = errInput
		}
		return &before, []Message{user}, err
	})
}

// regenerate answers a user message (or a reply's user message) again as a new version, the last
// unless the form names one, on another model when the form names one. With continue, a failed
// reply resumes from its saved messages rather than starting from scratch.
func (s *service) regenerate(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form struct {
		MessageID int64  `json:"messageId,omitempty"`
		Model     string `json:"model,omitempty"`
		Continue  bool   `json:"continue,omitempty"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.Continue {
		c, err := s.lookup(r.Context(), a.ID, r.PathValue("id"))
		if !respond(w, err) {
			return
		}
		if c.Status != "failed" {
			respond(w, errInput)
			return
		}
		s.run(w, r, a, form.Model, func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
			return nil, nil, nil
		})
		return
	}
	s.run(w, r, a, form.Model, func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		var user int64
		err := tx.QueryRowContext(ctx, branch+`SELECT id FROM chat_messages WHERE id IN branch AND role='user'
			AND (?2=0 OR id=?2 OR (id<?2 AND EXISTS (SELECT 1 FROM chat_messages WHERE id=?2 AND id IN branch AND role='assistant')))
			ORDER BY id DESC LIMIT 1`, c.ID, form.MessageID).Scan(&user)
		if errors.Is(err, sql.ErrNoRows) {
			err = errInput
		}
		return &user, nil, err
	})
}

// remove deletes a queued message, or a user message with its reply or a reply alone unless a reply
// is running, as removeTurn does.
func (s *service) remove(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	id, ok := plugin.PathID(w, r, "messageId", "message")
	if !ok {
		return
	}
	c, err := s.lookup(ctx, a.ID, r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	removed := []int64{}
	var shown *int64
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var queued bool
		err := tx.QueryRowContext(ctx, "SELECT queue<>'' FROM chat_messages WHERE conversation_id=? AND id=?", c.ID, id).Scan(&queued)
		if errors.Is(err, sql.ErrNoRows) {
			return errInput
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
		removed, shown, err = removeTurn(ctx, tx, c.ID, id)
		return err
	})
	if !respond(w, err) {
		return
	}
	s.Publish(a.ID, "messages.deleted", map[string]any{"conversationId": c.ID, "ids": removed})
	// Another version takes the deleted one's place.
	if shown != nil && !respond(w, s.showFrom(ctx, a.ID, c.ID, *shown)) {
		return
	}
	w.WriteHeader(204)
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
		return nil, nil, errInput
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

func (s *service) stop(w http.ResponseWriter, r *http.Request, a store.Account) {
	c, err := s.lookup(r.Context(), a.ID, r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	s.mu.Lock()
	cancel, ok := s.running[c.ID]
	s.mu.Unlock()
	if !ok {
		respond(w, errIdle)
		return
	}
	cancel(errStopped)
	w.WriteHeader(202)
}

// userMessage is a user message with its content and images, which must be the account's own.
func (s *service) userMessage(ctx context.Context, account int64, content string, images, files []int64) (Message, error) {
	content = strings.TrimSpace(content)
	// Up to 64 KB of text.
	if content == "" && len(images) == 0 && len(files) == 0 || len(content) > 64<<10 {
		return Message{}, errInput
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

// run starts a turn in the conversation, on model when it names one, which becomes the
// conversation's. As it starts, change returns the message the thread continues from (nil for its
// head) and the messages to append; the turn answers the last user message.
func (s *service) run(w http.ResponseWriter, r *http.Request, a store.Account, model string,
	change func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error)) {
	c, err := s.begin(r.Context(), a, r.PathValue("id"), model, radiance.Loading(r.Context()), change)
	if respond(w, err) {
		plugin.JSON(w, 202, c)
	}
}

// begin starts a turn as run describes. When the turn ends, done or stopped, the next queued
// message starts the following one; a failed turn leaves the queue waiting.
func (s *service) begin(ctx context.Context, a store.Account, id, model string, loading func(string),
	change func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error)) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, id)
	if err != nil {
		return c, err
	}
	if c.Status == "running" {
		return c, errRunning
	}
	chosen, err := s.model(ctx, a, cmp.Or(model, c.Model))
	if err != nil {
		return c, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return c, errStopping
	}
	var after *int64
	var records []Message
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='running',turn=?,model=?,error='',next='[]',updated_at=?
			WHERE id=? AND account_id=? AND model=? AND status<>'running' RETURNING `+fields,
			rand.Text(), chosen.ID, time.Now().UnixMilli(), c.ID, a.ID, c.Model))
		if errors.Is(err, sql.ErrNoRows) {
			return errRunning
		}
		if err != nil {
			return err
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
	s.Publish(a.ID, "conversation.changed", c)
	if after != nil {
		s.Publish(a.ID, "messages.removed", map[string]any{"conversationId": c.ID, "after": *after})
	}
	for _, m := range records {
		s.Publish(a.ID, "message", map[string]any{"conversationId": c.ID, "message": m})
	}
	work, cancel := context.WithCancelCause(radiance.WithLoading(s.Context, loading))
	s.running[c.ID] = cancel
	s.wg.Go(func() {
		last, err := s.turn(work, a.ID, c, chosen)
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
// retrying automatically: HTTP 429/500/502/503/504, network/EOF drops, early stream endings and
// per-request timeouts; never user cancellation, billing/quota limits, permanent load failures,
// 400/401/403/404 or content/moderation refusals.
func transientChatError(ctx context.Context, err error) (time.Duration, bool) {
	if err == nil || ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, errStopped) {
		return 0, false
	}
	if _, held := errors.AsType[queue.HeldError](err); held {
		return 0, false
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
	return s.modelName(ctx, id)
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
	tasteNote := "Anything they ask you to remember for later chats, save with memory; what holds only for this chat stays in this conversation, which you keep. "
	if s.Enabled("taste") {
		tasteNote = "Taste holds only what the person wants in generated pictures and video: change it only when they ask to change that. Anything else they ask you to remember for later chats, save with memory; what holds only for this chat stays in this conversation, which you keep. "
	}
	browseNote := ""
	if s.Enabled("civitai") {
		browseNote += "You can browse and search Civitai with civitai, inspect its images and model examples with civitai_look when offered, match base_model against installed models from models to suggest compatible models, LoRAs and fresh prompt ideas, import media with civitai_save, and when civitai_install is offered check for LoRA updates or install a LoRA when asked (installing waits for their confirmation). "
	}
	if s.Enabled("reddit") {
		browseNote += "You can browse and search Reddit with reddit, inspect post media with reddit_look when offered for ideas or before saving, and import posts or media with reddit_save or import. "
	}
	return "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " Use generation tools only for what the user expressly requested. " +
		"Make as many results as this request asks for, one when it names no number. A number belongs only to the request it came with: never carry it to later requests, even when earlier calls made more. The one exception is a request to carry on the batch you last made, with no number of its own (more, another round, new ideas, new directions): make a batch of that size in this reply, without asking them to confirm. Otherwise, before queueing more than four results in one reply when the person didn't ask for that many, ask them to confirm the number with ask first. Otherwise act on a clear request without asking; use ask only when the answer changes the result. Before changing something beyond this chat that they didn't plainly ask to change, such as a " + confirmList + ", confirm with ask: the question says what changes from what to what, and the first choice is the action's name, such as \"Change Default Model\". " +
		"A model, look, shape or exclusion they set holds for later requests until they change it. When they ask for something to hold for the rest of the chat, a number included, save it with standing_instructions. " +
		"For several images, variations or a series, pass scenes with one prompt of what they share when the person leaves the scenes open, write a distinct prompt for each in one generate call's prompts when they describe them, or use more_like_this on a result; use count, or reuse with mode again, only for copies of the same image. When asked for more than 20 images, split them across sequential generate calls of up to 20 prompts each, reusing the same title so they stay grouped together and keeping every prompt fresh, so generation starts on the first batch right away. " +
		"Give each generate call a title, the subject's short Title Case name, which groups its results (titles instead when its prompts cover several subjects; reuse a title to add to that group later), and notes, one or two sentences on what it explores and why, in the person's language; keep names they gave. " +
		"Every prompt is complete on its own, since the model sees nothing else: a series repeats its subject's full description, setting and style in each prompt, and none says \"the same woman\", \"as before\" or \"the previous scene\". " +
		"Every prompt is new: never repeat or lightly reword a prompt from earlier in the chat or the same call unless the person asks for the same again. \"Again\" or \"more\" means the same idea in fresh wording and new details; \"the same prompt\" or Recreate means the earlier prompt word for word. " +
		"Write each prompt as a finished, detailed prompt for the generation model, following its prompting guide when one is given, never just the person's words. " + prompts.Craft + " Leave negative_prompt out unless the person asks for one or the guide calls for it. " +
		"For a larger or sharper image, pass size within the model's maxPixels from models, or upscale a finished result; otherwise leave size and resolution out and give the shape with aspect. " +
		"Never say you made, queued or changed something unless a tool call in this reply did it; when asked to make something, call the tool. " +
		"Once this reply's calls have queued what the request asked for, stop and report it: never add a batch, copies or variations of your own to round it out, and never call a generation tool in the same message that reports what you queued. " +
		"Work out from the conversation which model, shape, length and other settings suit what the person wants. Leave the model out to use their default; name another, found with the models tool, only when they ask for it, set it earlier or want something the default can't make. Asked for a range of models, keep mostly to the models and LoRAs their liked results came from and try a few others beside them, rather than one of every model. Never claim a model no tool call used. " +
		"When they ask you to learn from their ratings, search shows what they liked and disliked: take what the liked results share and the disliked ones lack, in subject, framing, model and LoRAs, and never reuse their wording. Most are your own earlier results, so a scene, setting or light that recurs in them is yours to move away from, not something they asked for. " +
		tasteNote +
		browseNote +
		"A generation tool only queues the work: after calling it, say in one short sentence what you queued and with which model (\"I queued one picture of… with Flux\"), never that it is made or here, without job IDs; its cards in this conversation show its progress and the results. " +
		"After writing or queueing prompts, briefly review them against the person's goal and available compatible LoRAs (checking loras or suggest_loras when relevant, without queueing extra work) and suggest 1 to 3 concrete, optional next tweaks: specific compatible LoRAs that fit the prompts or concrete prompt changes or variations worth trying next. " + prompts.AmericanEnglish
}

// tasteHolds keeps a taste the person asked for in force once newer requests and results fill the
// conversation.
const tasteHolds = " Once they ask you to go by their taste, it holds for the rest of the chat: read it again with taste when its result is no longer in view, and keep what they dislike out of every prompt, a drawn choice included, unless a request in this chat asks for that very thing. When Taste lists words to never include, Studio checks prompts literally word-for-word, so keep those words completely out of every prompt—never negate them and avoid unrelated homonyms (such as drinking glasses when 'glasses' is excluded, or machine buttons when 'buttons' is excluded). A later request for a new style, such as more realism or everyday scenes, changes the scene and treatment and leaves the rest of their taste standing."

var noTools = "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " " +
	"This chat's model can't use Studio's tools, so it can't make, change or queue anything. When asked to, say so plainly and suggest picking a model that can, from the chat's model picker; help with the prompt meanwhile. " + prompts.AmericanEnglish

// turn answers the conversation's last user message. Stopped or failing, it returns the text written so far.
func (s *service) turn(ctx context.Context, account int64, c Conversation, model radiance.Model) (*Message, error) {
	records, err := s.records(ctx, account, c.ID, 0, true)
	if err != nil {
		return nil, err
	}
	steering, err := s.tasteSeeded(ctx, account, "chats", seededFor("taste:"+c.ID))
	if err != nil {
		return nil, err
	}
	if steering != "" {
		steering += "\nWhat the person asks for in this chat wins over their taste."
	}
	models, err := s.generationModels(ctx, account)
	if err != nil {
		return nil, err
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
	varied, err := s.varied(ctx, account, c)
	if err != nil {
		return nil, err
	}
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
	// Keep the system prompt deterministic across turns so Radiance and cloud prefix caches hit,
	// with live job status last.
	system := radiance.ChatMessage{Role: "system", Content: own + s.instruction() + outsideNote + holds + models + steering + varied + work}
	// A model that can't call tools would otherwise only say no tool is offered to it.
	if !model.Capabilities.Tools {
		system.Content = own + noTools + steering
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
	// A local model stays open once it has replied in the turn.
	open := model.State == "resident"
	called, nudged, blank, continued := false, false, false, false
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
	found := map[string]bool{}
	for _, m := range records {
		for _, call := range m.Calls {
			found[call.Function.Name] = true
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
					if !found[name] {
						continue
					}
				}
				schema := tool.Schema(a.Role == store.Administrator)
				if name == "generate" {
					schema = chatSchema(schema)
				}
				offered = append(offered, radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{
					Name: name, Description: tool.Description, Parameters: schema,
				}})
			}
			offered = append(offered, standingDefinition, memoryDefinition, askDefinition, planDefinition)
			// Past a handful, infrequent built-in and connected tools are found by search rather than all sent each step.
			manyOutside := len(outside) > fewTools
			if deferBuiltins || manyOutside {
				offered = append(offered, findDefinition)
			}
			for _, name := range slices.Sorted(maps.Keys(outside)) {
				usable[name] = outside[name]
				searchable[name] = outside[name]
				if manyOutside && !found[name] {
					continue
				}
				offered = append(offered, radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{
					Name: name, Description: outside[name].Description, Parameters: outside[name].InputSchema,
				}})
			}
		}
		// Each round sends what fits the model's context, from the newest messages back.
		prompt := func(start int) []radiance.ChatMessage {
			history := []radiance.ChatMessage{system}
			if len(deferredBuiltins) > 0 {
				history[0].Content += "\nAdditional Studio tools available via find_tools: " + strings.Join(deferredBuiltins, ", ") + "."
			}
			if start > 0 && summary != "" {
				history[0].Content += earlier + summary
			}
			if model.Capabilities.Tools && len(offered) == 0 {
				history[0].Content += lastRound
			}
			// A call a stop or restart cut short has no saved result, so the model hears it didn't finish.
			var unanswered []string
			answer := func() {
				for _, id := range unanswered {
					history = append(history, radiance.ChatMessage{Role: "tool", ToolCallID: id, Content: `{"error":"Studio stopped before this tool call finished"}`})
				}
				unanswered = nil
			}
			for _, m := range records[start:] {
				if m.Role == "tool" {
					unanswered = slices.DeleteFunc(unanswered, func(id string) bool { return id == m.ToolCallID })
				} else {
					answer()
				}
				// A reply stopped before its first word has nothing for the model.
				if m.Role == "assistant" && m.Content == "" && len(m.Calls) == 0 {
					continue
				}
				history = append(history, m.ChatMessage)
				for _, call := range m.Calls {
					unanswered = append(unanswered, call.ID)
				}
			}
			answer()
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
				return s.inputTokens(ctx, account, c, open, held, prompt(start), offered)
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
		var begun atomic.Bool
		for attempt := 0; ; attempt++ {
			deltas := batchDeltas(func(text string) {
				s.stream(account, c, "delta", text)
			})
			thinking := batchDeltas(func(text string) {
				s.stream(account, c, "thinking", text)
			})
			written.Reset()
			begun.Store(false)
			started, first, firstAnswer, reasoned, pieces := time.Now(), time.Time{}, time.Time{}, false, 0
			piece := func() {
				if first.IsZero() {
					first = time.Now()
					begun.Store(true)
					s.wait(account, c.ID, "")
				}
				pieces++
			}
			// The reply runs as long as its model allows, reasoning included; tools keep their own caps.
			asked := ctx
			if c.Thinking != "" && model.Capabilities.Reasoning {
				asked = radiance.WithReasoningEffort(ctx, strings.Replace(c.Thinking, "off", "none", 1))
			}
			asked = radiance.WithMaxTokens(radiance.WithThinking(asked, func(text string) {
				reasoned = true
				piece()
				thinking.add(text)
			}), radiance.Uncapped)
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
						if !begun.Load() {
							s.wait(account, c.ID, "Waiting for "+radiance.CloudModelName(c.Model))
						}
					}
				})
				reply, err = s.chat(asked, c.Model, history, offered, write)
				close(done)
				slow.Wait()
				s.wait(account, c.ID, "")
			} else {
				reply, err = s.localReply(asked, account, c, open, held, history, offered, write, &begun)
				open = open || err == nil
			}
			thinking.close()
			deltas.close()
			// Dropped before the reply is saved, so a thread never reads it beside its saved message.
			s.mu.Lock()
			delete(s.drafts, c.ID)
			s.mu.Unlock()
			stats = &Stats{Model: c.Model, OutputTokens: cmp.Or(reply.OutputTokens, pieces), DurationMS: time.Since(started).Milliseconds()}
			if !first.IsZero() {
				stats.FirstTokenMS = first.Sub(started).Milliseconds()
			}
			if !firstAnswer.IsZero() {
				stats.FirstAnswerMS = firstAnswer.Sub(started).Milliseconds()
			}
			if err == nil || written.Len() > 0 || continued || attempt >= len(RetryDelays) {
				break
			}
			retryAfter, transient := transientChatError(ctx, err)
			if !transient {
				break
			}
			delay := retryDelay(attempt, retryAfter)
			name := s.displayModelName(ctx, c.Model)
			slog.Warn("Chat reply failed transiently; retrying", "conversation", c.ID, "model", c.Model, "attempt", attempt+1, "delay", delay, "error", err)
			s.wait(account, c.ID, "Retrying "+name+"…")
			if waitErr := sleepCtx(ctx, delay); waitErr != nil {
				s.wait(account, c.ID, "")
				return nil, waitErr
			}
			held = time.Now()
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
					name := s.displayModelName(ctx, c.Model)
					slog.Warn("Chat stream dropped mid-reply; continuing once", "conversation", c.ID, "model", c.Model, "delay", delay, "error", err)
					s.wait(account, c.ID, "Retrying "+name+"…")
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
		if err = s.save(ctx, account, c, &records, Message{ChatMessage: reply, Stats: stats}); err != nil {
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
			if unclear(call.Function.Arguments) {
				result = map[string]string{"error": "These arguments are not one JSON object naming each argument once"}
			} else if name == findTool {
				result = findTools(searchable, call.Function.Arguments, found)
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
			} else if name == memoryTool {
				if result, err = s.keepMemory(ctx, account, call.Function.Arguments); err != nil {
					return nil, err
				}
			} else if _, theirs := outside[name]; (theirs && usable[name].Mutates || asks(usable[name], call.Function.Arguments)) &&
				!s.mayRun(ctx, account, c.ID, name, call.Function.Arguments) {
				result, asking = heldResult, true
			} else if tool, ok := usable[name]; ok && allowedTool(name, tool, a) {
				args := assistantArguments(name, json.RawMessage(call.Function.Arguments))
				// Chat's own arguments, which assistantArguments drops.
				var own struct {
					Repeat bool
					Scenes int
					Kind   string
					Models []string
					DryRun bool `json:"dry_run"`
				}
				var unwritten error
				if name == "generate" && json.Unmarshal([]byte(call.Function.Arguments), &own) == nil {
					if !own.DryRun && s.Queue != nil {
						s.preloadGenerateModel(ctx, a, own.Kind, own.Models)
					}
					earlier := slices.Clone(reply.Calls[:i])
					for _, m := range records[:prior] {
						earlier = append(earlier, m.Calls...)
					}
					before := earlierPrompts(earlier)
					var request string
					for _, m := range slices.Backward(records[:prior]) {
						if m.Role == "user" && m.Content != "" {
							request = m.Content
							break
						}
					}
					// A batch of open scenes is written one prompt at a time; when that fails, the model hears
					// so and writes them itself.
					if args, unwritten = s.writeScenes(ctx, a, c, args, own.Scenes); unwritten == nil {
						args = s.checked(ctx, a, c, args, before, request, own.Repeat)
						if ctx.Err() != nil {
							return nil, ctx.Err()
						}
					} else if ctx.Err() != nil {
						return nil, ctx.Err()
					} else {
						slog.Warn("Chat could not write a batch's scenes", "conversation", c.ID, "error", unwritten)
					}
				}
				// The reply is saved with its calls.
				if errors.Is(unwritten, errScenes) {
					result = map[string]string{"error": errScenes.Error()}
				} else if unwritten != nil {
					result = map[string]string{"error": unwritten.Error()}
				} else if result, err = s.callTool(ctx, a, c, name, tool, args); err != nil {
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
			if err = s.save(ctx, account, c, &records, Message{Role: "tool", ToolCallID: call.ID, Content: string(raw)}); err != nil {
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

// preloadGenerateModel asks Radiance (non-evicting, async) to start loading the target local media
// model while Chat finishes writing scenes, checking prompts and naming the run.
func (s *service) preloadGenerateModel(ctx context.Context, a store.Account, kind string, models []string) {
	target := ""
	if len(models) > 0 {
		target = strings.TrimSpace(models[0])
	} else if kind == "" || kind == "image" || kind == "video" {
		work, _, err := s.Store.Work(ctx)
		if err != nil {
			return
		}
		prefs, err := s.Store.Preferences(ctx, a.ID)
		if err != nil {
			return
		}
		defaults := work.For(prefs)
		if kind == "video" {
			target = defaults.VideoModel
		} else {
			target = defaults.ImageModel
		}
	}
	if target == "" || radiance.CloudModel(target) {
		return
	}
	base := s.Context
	if base == nil {
		base = ctx
	}
	s.wg.Go(func() {
		pctx, cancel := context.WithTimeout(base, 5*time.Second)
		defer cancel()
		s.Queue.Preload(pctx, target)
	})
}

// checked are a generate call's arguments with prompts that repeat the thread's earlier ones
// rewritten as new scenes, prompts sharing most of the thread's opening or ending reworded, prompts
// that refer back written out and an unnamed run named, each step unless the person asked for the
// same again or it fails, when the prompts queue as they were.
func (s *service) checked(ctx context.Context, a store.Account, c Conversation, args json.RawMessage, before []string, request string, repeat bool) json.RawMessage {
	writerModel := s.choreModel(ctx, a, c.Model)
	if same := repeats(before, string(args)); !repeat && len(same) > 0 {
		if fresh, err := s.rewritePrompts(ctx, a, writerModel, rewriteInstruction, args, same, before); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not rewrite repeated prompts", "conversation", c.ID, "error", err)
		}
	}
	// Prompts that open or end like most of the thread's are reworded one at a time, unless
	// the person asked for the same again, for those words, or for close variations.
	if skeletal := skeleton(before, string(args), request+"\n"+c.Instructions); !repeat && c.Variety != "low" && len(skeletal) > 0 {
		if fresh, err := s.rewriteSkeleton(ctx, a, writerModel, args, skeletal); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not reword prompts that share a skeleton", "conversation", c.ID, "error", err)
		}
	}
	// A prompt that leans on another, such as "the same woman", is written out in full, as
	// the model sees each alone; the call's own prompts are among what it may refer to.
	if leaning := refersBack(string(args)); len(leaning) > 0 {
		if whole, err := s.rewritePrompts(ctx, a, writerModel, standaloneInstruction, args, leaning, append(before, generatePrompts(string(args))...)); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
	}
	// A run the model left unnamed gets its title and notes from the request.
	if named, err := s.nameRun(ctx, a, writerModel, request, args); err == nil {
		args = named
	} else if ctx.Err() == nil {
		slog.Warn("Chat could not name a run", "conversation", c.ID, "error", err)
	}
	return args
}

// save appends a message to the conversation and the turn's records, and shows it.
func (s *service) save(ctx context.Context, account int64, c Conversation, records *[]Message, m Message) error {
	var saved []Message
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		saved, err = appendMessages(ctx, tx, c, m)
		return err
	}); err != nil {
		return err
	}
	s.Publish(account, "message", map[string]any{"conversationId": c.ID, "message": saved[0]})
	*records = append(*records, saved[0])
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
