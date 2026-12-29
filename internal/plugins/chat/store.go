package chat

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/domains"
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
	// Instructions are the person's own, sent to the model before Studio's.
	Instructions string `json:"instructions,omitempty"`
	// Thinking is how hard a reasoning model thinks: off, low, medium or high; empty leaves it to
	// the model.
	Thinking string `json:"thinking,omitempty"`
	// Variety is how far a batch's prompts differ from one another: low or high; empty is between.
	Variety string `json:"variety,omitempty"`
	// Temperature and TopP are how freely the preset the chat was set up with has it write, unset for
	// the model's own, and FallbackModel answers where Model fails or refuses.
	Temperature   *float64 `json:"temperature,omitempty"`
	TopP          *float64 `json:"topP,omitempty"`
	FallbackModel string   `json:"fallbackModel,omitempty"`
	// Servers are the outside MCP servers whose tools the chat offers.
	Servers []string `json:"servers,omitempty"`
	// Characters are the saved characters the chat keeps in what it generates, in the order picked.
	Characters []int64 `json:"characters,omitempty"`
	// Next are short messages the person might send after the newest reply, which a new turn clears.
	Next []string `json:"next,omitempty"`
	// Pinned conversations head the list.
	Pinned bool `json:"pinned,omitempty"`
	// Waiting is what a running reply on a local model waits for before its first token, such as
	// loading the model or memory; Studio keeps it only while it lasts.
	Waiting string `json:"waiting,omitempty"`
	// Preview is the start of the newest message or reply with text, and Cover the newest item the
	// chat made, for its row in the list.
	Preview string `json:"preview,omitempty"`
	Cover   int64  `json:"cover,omitempty"`
	// Match is, in a search, the newest message or reply containing the query, of those on show if
	// any do, with the line it appears on; nil when only the title matches.
	Match *Match `json:"match,omitempty"`
	// Unsent is the message the person is writing, read only when the conversation opens.
	Unsent string `json:"unsent,omitempty"`
}

type Message struct {
	ID   int64  `json:"id"`
	Turn string `json:"turn"`
	radiance.ChatMessage
	// Images are the media IDs of the images a user message carries.
	Images []int64 `json:"images,omitempty"`
	// Files are the PDFs and text files a user message attaches.
	Files []File `json:"files,omitempty"`
	Stats *Stats `json:"stats,omitempty"`
	// Writers are the text models that wrote the prompts of a tool result's call.
	Writers []string `json:"writers,omitempty"`
	// TimeZone is the browser's a user message was sent from.
	TimeZone string `json:"timeZone,omitempty"`
	// Queue is "next" for a message waiting for the running turn to end and "steer" for one waiting
	// for its next step; it is empty once the message is sent.
	Queue string `json:"queue,omitempty"`
	// Versions place a sent message among its siblings, the other edits of a message or other
	// replies to it, when it has any.
	Versions *Versions `json:"versions,omitempty"`
}

// Versions is a message's place, from 1, among the Count versions at its point in the thread, which
// IDs lists in order.
type Versions struct {
	Index int     `json:"index"`
	Count int     `json:"count"`
	IDs   []int64 `json:"ids"`
}

// Stats is how an assistant message was written: its model, its length in tokens (as the server
// counted them, else its streamed pieces) and, in milliseconds, how long until its first token,
// first visible answer after reasoning, and in all; Stopped marks a reply the person stopped.
type Stats struct {
	Model         string `json:"model"`
	OutputTokens  int    `json:"outputTokens"`
	FirstTokenMS  int64  `json:"firstTokenMs,omitempty"`
	FirstAnswerMS int64  `json:"firstAnswerMs,omitempty"`
	DurationMS    int64  `json:"durationMs"`
	Stopped       bool   `json:"stopped,omitempty"`
}

const fields = `id,title,model,status,error,turn,updated_at,context_from,instructions,thinking,variety,temperature,top_p,fallback_model,servers,next,pinned,
	(SELECT json_group_array(k.character_id ORDER BY k.id) FROM chat_characters k WHERE k.conversation_id=chat_conversations.id),
	preview,
	coalesce((SELECT r.id FROM media r WHERE r.account_id=chat_conversations.account_id AND r.origin_ref=chat_conversations.id
		AND r.origin_ref<>'' AND r.origin='chat' AND r.hidden=0 AND r.deleted_at IS NULL ORDER BY r.id DESC LIMIT 1),0)`

// Match is a message a search found and the line of it that matched.
type Match struct {
	MessageID int64  `json:"messageId"`
	Line      string `json:"line"`
}

func scan(row interface{ Scan(...any) error }, extra ...any) (Conversation, error) {
	var c Conversation
	var servers, next, characters []byte
	err := row.Scan(append([]any{&c.ID, &c.Title, &c.Model, &c.Status, &c.Error, &c.Turn, &c.UpdatedAt, &c.ContextFrom, &c.Instructions,
		&c.Thinking, &c.Variety, &c.Temperature, &c.TopP, &c.FallbackModel, &servers, &next, &c.Pinned, &characters, &c.Preview, &c.Cover}, extra...)...)
	if err == nil {
		err = errors.Join(json.Unmarshal(servers, &c.Servers), json.Unmarshal(next, &c.Next), json.Unmarshal(characters, &c.Characters))
	}
	return c, err
}

// matchedLine is the line of text holding query, ignoring case, cut to about 160 characters
// around it.
func matchedLine(text, query string) string {
	for line := range strings.Lines(text) {
		at := strings.Index(strings.ToLower(line), strings.ToLower(query))
		if at < 0 {
			continue
		}
		if start := at - 60; start > 0 {
			line = "…" + strings.TrimLeftFunc(strings.ToValidUTF8(line[start:], ""), unicode.IsSpace)
		}
		return radiance.Truncate(strings.TrimSpace(line), 160)
	}
	return ""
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

// listing is what a conversation list shows: those matching Query, which searches titles and
// the person's messages and replies ignoring case, and the filters, in Sort's order.
type listing struct {
	Query string
	// Sort is "" (latest change first) or activeReverse, newest or oldest (by first message), name or nameReverse.
	Sort string
	// Media keeps chats that made an item, Pinned only pinned ones and Model those on that model.
	Media, Pinned bool
	Model         string
	// found is what the index finds of Query, which list reads where it isn't given.
	found foundIn
}

// foundIn are the messages and replies holding a query, by conversation, queued ones included.
type foundIn map[string][]int64

// listOrders are each sort's key and direction.
var listOrders = map[string]struct {
	key  string
	desc bool
}{
	"":              {"updated_at", true},
	"activeReverse": {"updated_at", false},
	"newest":        {"(SELECT min(m.id) FROM chat_messages m WHERE m.conversation_id=chat_conversations.id)", true},
	"oldest":        {"(SELECT min(m.id) FROM chat_messages m WHERE m.conversation_id=chat_conversations.id)", false},
	"name":          {"lower(title)", false},
	"nameReverse":   {"lower(title)", true},
}

// ConversationFacets lists which filter choices actually exist among the account's conversations.
type ConversationFacets struct {
	Models    []string `json:"models"`
	HasMedia  bool     `json:"hasMedia"`
	HasPinned bool     `json:"hasPinned"`
}

func (s *service) conversationFacets(ctx context.Context, account int64) (ConversationFacets, error) {
	out := ConversationFacets{Models: []string{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var total, pinned, media int
		if err := tx.QueryRowContext(ctx, `SELECT count(*), coalesce(sum(pinned<>0),0),
			coalesce(sum(EXISTS (SELECT 1 FROM media r WHERE r.account_id=chat_conversations.account_id AND r.origin_ref=chat_conversations.id
				AND r.origin_ref<>'' AND r.origin='chat' AND r.hidden=0 AND r.deleted_at IS NULL)), 0)
			FROM chat_conversations WHERE account_id=? AND head<>0`, account).Scan(&total, &pinned, &media); err != nil {
			return err
		}
		out.HasPinned = pinned > 0 && pinned < total
		out.HasMedia = media > 0 && media < total
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT model FROM chat_conversations WHERE account_id=? AND head<>0 AND model<>'' ORDER BY model`, account)
		if err != nil {
			return err
		}
		out.Models, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var m string
			return m, rows.Scan(&m)
		})
		return err
	})
	return out, err
}

// list reads up to limit of the account's pinned or unpinned conversations that have messages
// and match l, after a cursor from a previous page, and the cursor for the next page, if any.
func (s *service) list(ctx context.Context, account int64, pinned bool, l listing, after string, limit int) ([]Conversation, string, error) {
	out := []Conversation{}
	order := listOrders[l.Sort]
	var afterKey any
	afterID := ""
	if after != "" {
		cut := strings.LastIndex(after, ".")
		if cut < 1 || cut == len(after)-1 {
			return nil, "", assistant.ErrInput
		}
		afterKey, afterID = after[:cut], after[cut+1:]
		if !strings.HasPrefix(order.key, "lower(") {
			n, err := strconv.ParseInt(after[:cut], 10, 64)
			if err != nil {
				return nil, "", assistant.ErrInput
			}
			afterKey = n
		}
	}
	dir, past := "ASC", ">"
	if order.desc {
		dir, past = "DESC", "<"
	}
	next := ""
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var args []any
		arg := func(value any) string {
			args = append(args, value)
			return "?" + strconv.Itoa(len(args))
		}
		where := "account_id=" + arg(account) + " AND pinned=" + arg(pinned) + " AND head<>0"
		if after != "" {
			where += " AND (" + order.key + ",id)" + past + "(" + arg(afterKey) + "," + arg(afterID) + ")"
		}
		if l.Query != "" {
			pattern := arg(likePattern(l.Query))
			// Reading a chat's own messages stops at the first that holds the query.
			said := `EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id=chat_conversations.id
				AND m.role IN ('user','assistant') AND m.content LIKE ` + pattern + ` ESCAPE '\')`
			if indexed(l.Query) {
				if l.found == nil {
					var err error
					if l.found, err = find(ctx, tx, account, l.Query); err != nil {
						return err
					}
				}
				holding, err := json.Marshal(slices.Collect(maps.Keys(l.found)))
				if err != nil {
					return err
				}
				said = "id IN (SELECT value FROM json_each(" + arg(string(holding)) + "))"
			}
			where += " AND (title LIKE " + pattern + ` ESCAPE '\' OR ` + said + ")"
		}
		if l.Media {
			where += ` AND EXISTS (SELECT 1 FROM media r WHERE r.account_id=chat_conversations.account_id AND r.origin_ref=chat_conversations.id
				AND r.origin_ref<>'' AND r.origin='chat' AND r.hidden=0 AND r.deleted_at IS NULL)`
		}
		if l.Model != "" {
			where += " AND model=" + arg(l.Model)
		}
		// Only the page's own rows look up their characters and cover.
		rows, err := tx.QueryContext(ctx, "WITH page(page_id,sort_key) AS MATERIALIZED (SELECT id,"+order.key+" FROM chat_conversations WHERE "+where+
			" ORDER BY "+order.key+" "+dir+",id "+dir+" LIMIT "+arg(limit+1)+") SELECT "+fields+
			",sort_key FROM page CROSS JOIN chat_conversations ON id=page_id ORDER BY sort_key "+dir+",id "+dir, args...)
		if err != nil {
			return err
		}
		var keys []string
		out, err = store.Collect(rows, func(rows *sql.Rows) (Conversation, error) {
			var key string
			c, err := scan(rows, &key)
			keys = append(keys, key)
			return c, err
		})
		if err != nil {
			return err
		}
		if len(out) > limit {
			out = out[:limit]
			next = keys[limit-1] + "." + out[limit-1].ID
		}
		if l.Query == "" {
			return nil
		}
		return matches(ctx, tx, l, out)
	})
	return out, next, err
}

func likePattern(query string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(query) + "%"
}

// indexed reports whether the index can answer a query. It holds whole words, which a query of one or two
// characters or of signs alone doesn't narrow, and a script written without spaces doesn't separate.
func indexed(query string) bool {
	return utf8.RuneCountInString(query) > 2 && !strings.ContainsRune(query, 0) &&
		strings.ContainsFunc(query, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }) &&
		!strings.ContainsFunc(query, func(r rune) bool { return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai) })
}

// find reads the account's messages and replies holding a query the index can answer: its words in a
// row, the last one as the start of a word, written as the query writes them but for case.
func find(ctx context.Context, tx *sql.Tx, account int64, query string) (foundIn, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.conversation_id,m.id FROM chat_search JOIN chat_messages m ON m.id=chat_search.rowid
		JOIN chat_conversations c ON c.id=m.conversation_id WHERE chat_search MATCH ?3 AND c.account_id=?1 AND m.content LIKE ?2 ESCAPE '\'`,
		account, likePattern(query), `"`+strings.ReplaceAll(query, `"`, `""`)+`"*`)
	if err != nil {
		return nil, err
	}
	found := foundIn{}
	_, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) {
		var conversation string
		err = rows.Scan(&conversation, &id)
		found[conversation] = append(found[conversation], id)
		return id, err
	})
	return found, err
}

// matches gives each conversation the newest sent message or reply its query finds, those on show
// before newer ones on other versions, as opening the result shows the one it names.
func matches(ctx context.Context, tx *sql.Tx, l listing, items []Conversation) error {
	at := make(map[string]int, len(items))
	chats, ids := []string{}, []int64{}
	useIndex := indexed(l.Query)
	for i, c := range items {
		at[c.ID] = i
		if found := l.found[c.ID]; !useIndex || len(found) > 0 {
			chats, ids = append(chats, c.ID), append(ids, found...)
		}
	}
	if len(chats) == 0 {
		return nil
	}
	among, err := json.Marshal(chats)
	if err != nil {
		return err
	}
	holds, given := `m.role IN ('user','assistant') AND m.content LIKE ?2 ESCAPE '\'`, likePattern(l.Query)
	if useIndex {
		raw, err := json.Marshal(ids)
		if err != nil {
			return err
		}
		holds, given = "m.id IN (SELECT value FROM json_each(?2))", string(raw)
	}
	// Each thread is walked back from its head only to its first match.
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE shown(conversation,id,parent,holds) AS (
				SELECT c.id,m.id,m.parent,`+holds+` FROM json_each(?1) j CROSS JOIN chat_conversations c ON c.id=j.value JOIN chat_messages m ON m.id=c.head
				UNION ALL SELECT s.conversation,m.id,m.parent,`+holds+` FROM shown s JOIN chat_messages m ON m.id=s.parent WHERE NOT s.holds),
			picked(id) AS (SELECT coalesce(max(iif(s.holds,s.id,NULL)),(SELECT m.id FROM chat_messages m
				WHERE m.conversation_id=s.conversation AND m.queue='' AND `+holds+` ORDER BY m.id DESC LIMIT 1)) FROM shown s GROUP BY s.conversation)
		SELECT m.conversation_id,m.id,m.content FROM picked p JOIN chat_messages m ON m.id=p.id`, string(among), given)
	if err != nil {
		return err
	}
	_, err = store.Collect(rows, func(rows *sql.Rows) (struct{}, error) {
		var id, content string
		var m Match
		err := rows.Scan(&id, &m.MessageID, &content)
		if err == nil {
			m.Line = matchedLine(content, l.Query)
			items[at[id]].Match = &m
		}
		return struct{}{}, err
	})
	return err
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

// branch lists, as SQL for a conversation's ID in ?1, the sent messages on the branch its head ends,
// for `id IN branch`; a branch's IDs rise from its first message to its head.
const branch = `WITH RECURSIVE branch(id) AS (SELECT head FROM chat_conversations WHERE id=?1 AND head<>0
	UNION ALL SELECT m.parent FROM chat_messages m JOIN branch b ON m.id=b.id WHERE m.parent<>0) `

// records reads the messages on a conversation's branch after an ID, queued ones included, with
// their versions; for history, all the sent ones.
func (s *service) records(ctx context.Context, account int64, id string, after int64, history bool) ([]Message, error) {
	out := []Message{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		query := branch + "SELECT " + messageFields + ` FROM chat_messages WHERE conversation_id=?1 AND id > ?3
			AND (queue<>'' OR id IN branch) AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2) ORDER BY id LIMIT ` + strconv.Itoa(pageSize+1)
		if history {
			query = branch + "SELECT " + messageFields + ` FROM chat_messages WHERE conversation_id=?1 AND id IN branch
				AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2) ORDER BY id`
		}
		rows, err := tx.QueryContext(ctx, query, id, account, after)
		if err != nil {
			return err
		}
		if out, err = store.Collect(rows, func(rows *sql.Rows) (Message, error) { return scanMessage(rows) }); err != nil || history {
			return err
		}
		return forThread(ctx, tx, id, out)
	})
	return out, err
}

// pageSize is the most messages one page of a thread holds.
const pageSize = 100

// recordsBefore reads the last messages on a conversation's branch before an ID, 0 for its newest
// with every queued one, and the ID to read back from next, 0 at the thread's start. A page starts
// where a turn does while it can, so a call and its result, and a reply's parts, come together.
func (s *service) recordsBefore(ctx context.Context, account int64, id string, before int64) (out []Message, next int64, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, branch+"SELECT "+messageFields+` FROM chat_messages WHERE conversation_id=?1
			AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2)
			AND (?3=0 AND queue<>'' OR id IN (SELECT id FROM branch WHERE ?3=0 OR id<?3 ORDER BY id DESC LIMIT ?4)) ORDER BY queue<>'',id`,
			id, account, before, pageSize+1)
		if err != nil {
			return err
		}
		if out, err = store.Collect(rows, func(rows *sql.Rows) (Message, error) { return scanMessage(rows) }); err != nil {
			return err
		}
		sent := slices.IndexFunc(out, func(m Message) bool { return m.Queue != "" })
		if sent < 0 {
			sent = len(out)
		}
		if sent > pageSize {
			from := pageStart(out[:sent])
			out, next = out[from:], out[from].ID
		}
		slices.SortFunc(out, func(a, b Message) int { return cmp.Compare(a.ID, b.ID) })
		return forThread(ctx, tx, id, out)
	})
	return out, next, err
}

// pageStart is where a page of the messages starts, after the first, which only shows more come
// before it: at the first turn to start, else at the first message that isn't a call's result.
func pageStart(items []Message) int {
	for i, m := range items[1:] {
		if m.Role == "user" && m.Turn != items[i].Turn {
			return i + 1
		}
	}
	return 1 + max(0, slices.IndexFunc(items[1:], func(m Message) bool { return m.Role != "tool" }))
}

// forThread makes messages what the thread reads: results as shown cuts them, with their versions.
func forThread(ctx context.Context, tx *sql.Tx, conversation string, items []Message) error {
	tools := map[string]string{}
	for i, m := range items {
		for _, call := range m.Calls {
			tools[call.ID] = call.Function.Name
		}
		if m.Role == "tool" {
			items[i].Content = shown(tools[m.ToolCallID], m.Content)
		}
	}
	return versions(ctx, tx, conversation, items)
}

// shown is a tool's result as the thread reads it: each job it queued as its ID and status and, when
// it queued none, each item it holds as its ID and kind, which the thread reads in full only once
// the call is opened; without Studio's notes to the model, which still reads the whole result. A
// long chat's job prompts and found items otherwise make most of what opening it downloads.
func shown(tool, content string) string {
	decoder := json.NewDecoder(strings.NewReader(content))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return content
	}
	if m, ok := value.(map[string]any); ok {
		delete(m, "note")
		if _, cut := m["unfinished"]; cut {
			delete(m, "unfinished")
			delete(m, "queued")
		}
	}
	keep := []string{"id", "status"}
	if tool == "queue" || tool == "control_queue" {
		// Activity's card lists the jobs themselves.
		keep = append(keep, "kind", "model", "prompt")
	}
	if !trimJobs(value, keep) {
		value = trimMedia(value)
	}
	// A result with nothing to trim keeps its text, which the thread reads parts of as written.
	data, err := json.Marshal(value)
	if err != nil || len(data) >= len(content) {
		return content
	}
	return string(data)
}

// trimJobs cuts the jobs a result lists to the fields to keep, reporting whether it lists any: its
// own "jobs", or the whole result as a list of only jobs. A record deeper in it with an ID and a
// status, such as a comparison or a Dream card, is no job of the call's.
func trimJobs(value any, keep []string) bool {
	var jobs []any
	switch v := value.(type) {
	case []any:
		jobs = v
	case map[string]any:
		jobs, _ = v["jobs"].([]any)
	}
	for _, x := range jobs {
		m, _ := x.(map[string]any)
		_, id := m["id"].(json.Number)
		_, status := m["status"].(string)
		if !id || !status {
			return false
		}
	}
	for _, x := range jobs {
		maps.DeleteFunc(x.(map[string]any), func(field string, _ any) bool { return !slices.Contains(keep, field) })
	}
	return len(jobs) > 0
}

// trimMedia cuts each gallery item a result holds, linked as `{media, file, thumbnail}` or whole, to
// its ID and kind.
func trimMedia(value any) any {
	switch v := value.(type) {
	case []any:
		for i, x := range v {
			v[i] = trimMedia(x)
		}
	case map[string]any:
		for k, x := range v {
			m, _ := x.(map[string]any)
			_, id := m["id"].(json.Number)
			_, kind := m["kind"].(string)
			if k == "media" && id && kind {
				v[k] = map[string]any{"id": m["id"], "kind": m["kind"]}
			} else {
				v[k] = trimMedia(x)
			}
		}
		if _, whole := v["mime"]; whole && v["id"] != nil && v["kind"] != nil {
			return map[string]any{"id": v["id"], "kind": v["kind"]}
		}
	}
	return value
}

// siblingsQuery selects the versions of the messages ?2 lists, in the conversation ?1. It names its
// index, as SQLite would otherwise read the whole conversation for its order.
const siblingsQuery = `SELECT id,parent,role FROM chat_messages INDEXED BY chat_message_children WHERE conversation_id=?1 AND queue='' AND role IN ('user','assistant')
	AND parent IN (SELECT parent FROM chat_messages WHERE id IN (SELECT value FROM json_each(?2))) ORDER BY id`

// versions places each sent message or reply among its siblings: the sent messages with its
// parent and role. It reads only what follows the same messages these do.
func versions(ctx context.Context, tx *sql.Tx, conversation string, items []Message) error {
	var ids []int64
	for _, m := range items {
		if m.Queue == "" && (m.Role == "user" || m.Role == "assistant") {
			ids = append(ids, m.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, siblingsQuery, conversation, string(raw))
	if err != nil {
		return err
	}
	type point struct {
		parent int64
		role   string
	}
	siblings := map[point][]int64{}
	of := map[int64]point{}
	if _, err = store.Collect(rows, func(rows *sql.Rows) (struct{}, error) {
		var id int64
		var p point
		err := rows.Scan(&id, &p.parent, &p.role)
		siblings[p], of[id] = append(siblings[p], id), p
		return struct{}{}, err
	}); err != nil {
		return err
	}
	for i, m := range items {
		if p, ok := of[m.ID]; ok && len(siblings[p]) > 1 {
			items[i].Versions = &Versions{Index: slices.Index(siblings[p], m.ID) + 1, Count: len(siblings[p]), IDs: siblings[p]}
		}
	}
	return nil
}

// appendMessages saves messages to the conversation and returns them as the thread shows them.
func appendMessages(ctx context.Context, tx *sql.Tx, c Conversation, items ...Message) ([]Message, error) {
	out := make([]Message, 0, len(items))
	for _, m := range items {
		data, err := messageValue(m)
		if err != nil {
			return nil, err
		}
		m.Turn = c.Turn
		// A sent message follows the conversation's head and becomes it; a queued one waits outside the tree.
		err = tx.QueryRowContext(ctx, `INSERT INTO chat_messages(conversation_id,turn,role,content,value,queue,parent)
			VALUES (?1,?2,?3,?4,json_remove(?5,'$.role'),?6,iif(?6='',(SELECT head FROM chat_conversations WHERE id=?1),0)) RETURNING id`,
			c.ID, c.Turn, m.Role, m.Content, data, m.Queue).Scan(&m.ID)
		if err == nil && m.Queue == "" {
			err = setHead(ctx, tx, c.ID, m.ID)
		}
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	// A reply written again arrives with its versions, so the thread shows the stepper at once.
	return out, versions(ctx, tx, c.ID, out)
}

// messageValue is a message's value column: all but its text and role, which have their own.
func messageValue(m Message) (string, error) {
	rest := m.ChatMessage
	rest.Content = ""
	data, err := json.Marshal(struct {
		radiance.ChatMessage
		Images   []int64  `json:"images,omitempty"`
		Files    []File   `json:"files,omitempty"`
		Stats    *Stats   `json:"stats,omitempty"`
		TimeZone string   `json:"timeZone,omitempty"`
		Writers  []string `json:"writers,omitempty"`
	}{rest, m.Images, m.Files, m.Stats, m.TimeZone, m.Writers})
	return string(data), err
}

// putMessage saves a message over the one with its ID, or appends it when it has none.
func putMessage(ctx context.Context, tx *sql.Tx, c Conversation, m Message) (Message, error) {
	if m.ID == 0 {
		saved, err := appendMessages(ctx, tx, c, m)
		if err != nil {
			return m, err
		}
		return saved[0], nil
	}
	data, err := messageValue(m)
	if err != nil {
		return m, err
	}
	m.Turn = c.Turn
	return m, tx.QueryRowContext(ctx, "UPDATE chat_messages SET content=?,value=json_remove(?,'$.role') WHERE id=? AND conversation_id=? RETURNING id",
		m.Content, data, m.ID, c.ID).Scan(&m.ID)
}

// setHead makes the branch ending at a message the conversation's.
func setHead(ctx context.Context, tx *sql.Tx, conversation string, id int64) error {
	_, err := tx.ExecContext(ctx, "UPDATE chat_conversations SET head=? WHERE id=?", id, conversation)
	return err
}

// resume restarts the turns a shutdown cut, from their saved messages. One that can't restart fails with Retry.
// Starting, it also clears files never attached.
func (s *service) resume(ctx context.Context) {
	type cut struct {
		account int64
		id      string
	}
	var cuts []cut
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := clearUnattached(ctx, tx); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `UPDATE chat_conversations SET status='idle' WHERE status='running' RETURNING account_id,id`)
		if err != nil {
			return err
		}
		cuts, err = store.Collect(rows, func(rows *sql.Rows) (cut, error) {
			var c cut
			return c, rows.Scan(&c.account, &c.id)
		})
		return err
	})
	if err != nil {
		slog.Error("Find chat replies to resume", "error", err)
	}
	s.sweepFiles(ctx)
	for _, c := range cuts {
		a, err := s.Store.EnabledAccount(ctx, c.account)
		if err == nil {
			_, err = s.begin(ctx, a, c.id, "", nil, func(context.Context, *sql.Tx, Conversation) (*int64, []Message, error) {
				return nil, nil, nil
			})
		}
		if err == nil {
			continue
		}
		slog.Warn("Resume a chat reply", "conversation", c.id, "error", err)
		var changed Conversation
		if s.Store.Write(context.WithoutCancel(ctx), func(tx *sql.Tx) error {
			changed, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='failed',error='Studio restarted during this reply',
				updated_at=? WHERE id=? AND status<>'running' RETURNING `+fields, time.Now().UnixMilli(), c.id))
			return err
		}) == nil {
			s.changed(c.account, changed)
		}
	}
}

// conversations reads the account's chats ids name for domains.Chats, most recently updated first.
func conversations(ctx context.Context, tx *sql.Tx, account int64, ids []string) ([]domains.Conversation, error) {
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,title,instructions FROM chat_conversations
		WHERE account_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC`, account, string(list))
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, scanNamed)
}

// recentConversations reads the account's latest chats for domains.Chats, leaving out any without a
// message the person sent.
func recentConversations(ctx context.Context, tx *sql.Tx, account, since int64, limit int) ([]domains.Conversation, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,title,instructions FROM chat_conversations c WHERE account_id=? AND updated_at>=? AND head<>0
		AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.role='user' AND m.queue='' AND trim(m.content)<>'')
		ORDER BY updated_at DESC,id LIMIT ?`, account, since, limit)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, scanNamed)
}

func scanNamed(rows *sql.Rows) (c domains.Conversation, err error) {
	return c, rows.Scan(&c.ID, &c.Title, &c.Instructions)
}
