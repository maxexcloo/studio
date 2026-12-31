package conversations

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
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/assistant"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/wording"
)

const fields = `id,title,model,status,error,turn,updated_at,context_from,nullif(room_left,-1),instructions,thinking,variety,temperature,top_p,fallback_model,servers,enhance,enhance_add_ons,next,pinned,
	(SELECT json_group_array(k.character_id ORDER BY k.id) FROM chat_characters k WHERE k.conversation_id=chat_conversations.id),
	preview,
	coalesce((SELECT r.id FROM media r WHERE r.account_id=chat_conversations.account_id AND r.origin_ref=chat_conversations.id
		AND r.origin_ref<>'' AND r.origin='chat' AND r.hidden=0 AND r.deleted_at IS NULL ORDER BY r.id DESC LIMIT 1),0)`

func scan(row interface{ Scan(...any) error }, extra ...any) (wire.Conversation, error) {
	var c wire.Conversation
	var servers, addOns, next, characters []byte
	err := row.Scan(append([]any{&c.ID, &c.Title, &c.Model, &c.Status, &c.Error, &c.Turn, &c.UpdatedAt, &c.ContextFrom, &c.RoomLeft, &c.Instructions,
		&c.Thinking, &c.Variety, &c.Temperature, &c.TopP, &c.FallbackModel, &servers, &c.Enhance, &addOns, &next, &c.Pinned, &characters, &c.Preview, &c.Cover}, extra...)...)
	if err == nil {
		err = errors.Join(json.Unmarshal(servers, &c.Servers), json.Unmarshal(next, &c.Next), json.Unmarshal(characters, &c.Characters))
	}
	if c.Enhance == settings.EnhanceOff {
		c.Enhance = ""
	}
	if err == nil && addOns != nil {
		err = json.Unmarshal(addOns, &c.EnhanceAddOns)
	}
	return c, err
}

// matchedLine is the line of text holding query, ignoring case, cut to about 160 characters
// around it.
func matchedLine(text, query string) string {
	query = strings.ToLower(query)
	for line := range strings.Lines(text) {
		before, _, found := strings.Cut(strings.ToLower(line), query)
		if !found {
			continue
		}
		// A letter's lower case can take more or fewer bytes, but is always one letter.
		if start := utf8.RuneCountInString(before) - 60; start > 0 {
			line = "…" + strings.TrimLeftFunc(string([]rune(line)[start:]), unicode.IsSpace)
		}
		return wording.Truncate(strings.TrimSpace(line), 160)
	}
	return ""
}

func (s *Service) Lookup(ctx context.Context, account int64, id string) (wire.Conversation, error) {
	var c wire.Conversation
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
	// found is what the index finds of Query, which page reads where it isn't given.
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

func (s *Service) facets(ctx context.Context, account int64) (wire.ConversationFacets, error) {
	out := wire.ConversationFacets{Models: []string{}}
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
		out.Models, err = database.Collect(rows, func(rows *sql.Rows) (string, error) {
			var m string
			return m, rows.Scan(&m)
		})
		return err
	})
	return out, err
}

// page reads up to limit of the account's pinned or unpinned conversations that have messages
// and match l, after a cursor from a previous page, and the cursor for the next page, if any.
func (s *Service) page(ctx context.Context, account int64, pinned bool, l listing, after string, limit int) ([]wire.Conversation, string, error) {
	out := []wire.Conversation{}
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
		out, err = database.Collect(rows, func(rows *sql.Rows) (wire.Conversation, error) {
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
	_, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) {
		var conversation string
		err = rows.Scan(&conversation, &id)
		found[conversation] = append(found[conversation], id)
		return id, err
	})
	return found, err
}

// matches gives each conversation the newest sent message or reply its query finds, those on show
// before newer ones on other versions, as opening the result shows the one it names.
func matches(ctx context.Context, tx *sql.Tx, l listing, items []wire.Conversation) error {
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
	_, err = database.Collect(rows, func(rows *sql.Rows) (struct{}, error) {
		var id, content string
		var m wire.Match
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

func scanMessage(row interface{ Scan(...any) error }) (wire.Message, error) {
	var m wire.Message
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

// Records reads the messages on a conversation's branch after an ID, queued ones included, with
// their versions; for history, all the sent ones.
func (s *Service) Records(ctx context.Context, account int64, id string, after int64, history bool) ([]wire.Message, error) {
	out := []wire.Message{}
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
		if out, err = database.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return scanMessage(rows) }); err != nil || history {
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
func (s *Service) recordsBefore(ctx context.Context, account int64, id string, before int64) (out []wire.Message, next int64, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, branch+"SELECT "+messageFields+` FROM chat_messages WHERE conversation_id=?1
			AND EXISTS (SELECT 1 FROM chat_conversations WHERE id=?1 AND account_id=?2)
			AND (?3=0 AND queue<>'' OR id IN (SELECT id FROM branch WHERE ?3=0 OR id<?3 ORDER BY id DESC LIMIT ?4)) ORDER BY queue<>'',id`,
			id, account, before, pageSize+1)
		if err != nil {
			return err
		}
		if out, err = database.Collect(rows, func(rows *sql.Rows) (wire.Message, error) { return scanMessage(rows) }); err != nil {
			return err
		}
		sent := slices.IndexFunc(out, func(m wire.Message) bool { return m.Queue != "" })
		if sent < 0 {
			sent = len(out)
		}
		if sent > pageSize {
			from := pageStart(out[:sent])
			out, next = out[from:], out[from].ID
		}
		slices.SortFunc(out, func(a, b wire.Message) int { return cmp.Compare(a.ID, b.ID) })
		return forThread(ctx, tx, id, out)
	})
	return out, next, err
}

// pageStart is where a page of the messages starts, after the first, which only shows more come
// before it: at the first turn to start, else at the first message that isn't a call's result.
func pageStart(items []wire.Message) int {
	for i, m := range items[1:] {
		if m.Role == "user" && m.Turn != items[i].Turn {
			return i + 1
		}
	}
	return 1 + max(0, slices.IndexFunc(items[1:], func(m wire.Message) bool { return m.Role != "tool" }))
}

// forThread makes messages what the thread reads: results as shown cuts them, with their versions.
func forThread(ctx context.Context, tx *sql.Tx, conversation string, items []wire.Message) error {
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
func versions(ctx context.Context, tx *sql.Tx, conversation string, items []wire.Message) error {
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
	if _, err = database.Collect(rows, func(rows *sql.Rows) (struct{}, error) {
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
			items[i].Versions = &wire.Versions{Index: slices.Index(siblings[p], m.ID) + 1, Count: len(siblings[p]), IDs: siblings[p]}
		}
	}
	return nil
}

// AppendMessages saves messages to the conversation and returns them as the thread shows them.
func AppendMessages(ctx context.Context, tx *sql.Tx, c wire.Conversation, items ...wire.Message) ([]wire.Message, error) {
	out := make([]wire.Message, 0, len(items))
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
func messageValue(m wire.Message) (string, error) {
	rest := m.ChatMessage
	rest.Content = ""
	data, err := json.Marshal(struct {
		radiance.ChatMessage
		Images   []int64     `json:"images,omitempty"`
		Files    []wire.File `json:"files,omitempty"`
		Stats    *wire.Stats `json:"stats,omitempty"`
		TimeZone string      `json:"timeZone,omitempty"`
		Writers  []string    `json:"writers,omitempty"`
	}{rest, m.Images, m.Files, m.Stats, m.TimeZone, m.Writers})
	return string(data), err
}

// PutMessage saves a message over the one with its ID, or appends it when it has none.
func PutMessage(ctx context.Context, tx *sql.Tx, c wire.Conversation, m wire.Message) (wire.Message, error) {
	if m.ID == 0 {
		saved, err := AppendMessages(ctx, tx, c, m)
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

// Save saves a message to the conversation, over the one it was where it has an ID, adds it to the
// turn's records and shows it.
func (s *Service) Save(ctx context.Context, account int64, c wire.Conversation, records *[]wire.Message, m wire.Message) error {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		m, err = PutMessage(ctx, tx, c, m)
		return err
	}); err != nil {
		return err
	}
	MessageSaved.Publish(s.Publish, account, wire.ThreadMessage{ConversationID: c.ID, Message: m})
	*records = append(*records, m)
	return nil
}

// MarkContext records the oldest message a turn sent its model, so the thread can show where
// earlier ones fell outside the model's context, and the percent of it left, -1 for not known.
func (s *Service) MarkContext(ctx context.Context, account int64, id string, from int64, left int) {
	var c wire.Conversation
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET context_from=?,room_left=? WHERE id=? AND account_id=? RETURNING `+fields,
			from, left, id, account))
		return err
	})
	if err != nil {
		slog.Warn("Save where a chat's context starts", "conversation", id, "error", err)
		return
	}
	s.Changed(account, c)
}
