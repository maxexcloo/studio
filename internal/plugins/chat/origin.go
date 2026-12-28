package chat

import (
	"context"
	"database/sql"
	"errors"
	"hash/fnv"
	"log/slog"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	// contextRoomRunes is how much of what was asked in a chat its writers read. Past it the oldest
	// requests are left out whole, for the chat's own summary where it has one.
	contextRoomRunes = 6000
	// attachedText is the longest attached text file writers read whole; a longer one is only named.
	attachedText = 4000
	// turnedDown is how many of a chat's latest disliked results writers are told of.
	turnedDown = 8
	// trailSteps is how many of a trail's latest steps writers read.
	trailSteps = 12
)

// Labels of the context that changes on its own as a turn ends, which steadyContext leaves out.
const (
	chatTitled = "Source chat: "
	chatReply  = "Assistant context in chat: "
)

// upTo lists, as SQL for a message's ID in ?1, it and the messages before it on its branch, for
// `id IN branch`.
const upTo = `WITH RECURSIVE branch(id) AS (SELECT ?1
	UNION ALL SELECT m.parent FROM chat_messages m JOIN branch b ON m.id=b.id WHERE m.parent<>0) `

// madeAt is the message whose result lists the job that made an item, or the nearest of its parents
// the chat made, and that message's turn; without one, the end of the chat's branch.
func madeAt(ctx context.Context, tx *sql.Tx, account int64, chat string, media int64) (id int64, turn string, err error) {
	err = tx.QueryRowContext(ctx, `WITH RECURSIVE line(id,job,parent,depth) AS (SELECT id,job_id,parent_id,0 FROM media WHERE id=?2 AND account_id=?3
			UNION ALL SELECT m.id,m.job_id,m.parent_id,l.depth+1 FROM media m JOIN line l ON m.id=l.parent WHERE m.account_id=?3 AND l.depth<50)
		SELECT c.id,c.turn FROM line l JOIN jobs j ON j.id=l.job JOIN chat_messages c ON c.conversation_id=?1 AND c.role='tool' AND c.queue=''
			AND EXISTS(SELECT 1 FROM json_tree(iif(json_valid(c.content),c.content,'null')) n
				WHERE n.type='object' AND n.value->>'id' IN (j.id,j.retry_of) AND n.value->>'status' IS NOT NULL)
		ORDER BY l.depth,c.id LIMIT 1`, chat, media, account).Scan(&id, &turn)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT head,turn FROM chat_conversations WHERE id=?`, chat).Scan(&id, &turn)
	}
	return id, turn, err
}

// chatOrigin is what Chat knows of an item whose origin is a chat or an Iterate trail, for
// plugin.Chats.
func (s *service) chatOrigin(ctx context.Context, account int64, item, origin store.Media) []string {
	var parts []string
	var err error
	switch {
	case origin.Origin == "chat" && origin.OriginRef != "":
		parts, err = s.chatContext(ctx, account, origin.OriginRef, item.ID, origin.ID)
	case strings.HasPrefix(origin.OriginRef, "trail:"):
		parts, err = s.trailContext(ctx, account, origin.OriginRef, origin.ID)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Read where an item came from", "media", item.ID, "error", err)
	}
	return parts
}

// chatContext is a chat's direction for a writer: its instructions, its characters, what was asked
// on the way to made, a result of the chat, or to now for 0, the reply that made it and the results
// the person turned down but item.
func (s *service) chatContext(ctx context.Context, account int64, chat string, item, made int64) ([]string, error) {
	var title, instructions, summary, reply string
	var summaryTo int64
	var asked []Message
	var refused []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT title,instructions,summary,summary_to FROM chat_conversations WHERE account_id=? AND id=?`,
			account, chat).Scan(&title, &instructions, &summary, &summaryTo); err != nil {
			return err
		}
		end, turn, err := madeAt(ctx, tx, account, chat, made)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, upTo+"SELECT "+messageFields+` FROM chat_messages WHERE id IN branch AND role='user' ORDER BY id`, end)
		if err != nil {
			return err
		}
		if asked, err = store.Collect(rows, func(rows *sql.Rows) (Message, error) { return scanMessage(rows) }); err != nil {
			return err
		}
		// The summary covers this item's part of the chat only where it ends on the way to it.
		if !slices.ContainsFunc(asked, func(m Message) bool { return m.ID == summaryTo }) {
			summary = ""
		}
		if made != 0 {
			// What the reply said once it had made the item, else the last it said before.
			err = tx.QueryRowContext(ctx, upTo+
				`SELECT content FROM chat_messages WHERE conversation_id=?2 AND queue='' AND role='assistant' AND trim(content)<>''
				 AND (id IN branch OR id>?1 AND turn=?3) ORDER BY id>?1 DESC, abs(id-?1) LIMIT 1`, end, chat, turn).Scan(&reply)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		// A prompt counts as turned down only when none of its results was kept.
		rows, err = tx.QueryContext(ctx, `SELECT prompt,max(issue) FROM media WHERE account_id=? AND origin='chat' AND origin_ref=? AND prompt<>''
			GROUP BY prompt HAVING min(verdict='hide') AND NOT max(id=?) ORDER BY max(id) DESC LIMIT ?`, account, chat, item, turnedDown)
		if err != nil {
			return err
		}
		refused, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var prompt, issue string
			err := rows.Scan(&prompt, &issue)
			line := "- " + radiance.Line(h3.Descriptive(prompt), 160)
			if issue != "" {
				line += " (" + issue + ")"
			}
			return line, err
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	var parts []string
	add := func(label, text string) {
		if text = strings.TrimSpace(text); text != "" {
			parts = append(parts, label+text)
		}
	}
	add(chatTitled, title)
	add("Chat direction: ", instructions)
	characters, err := s.kept(ctx, account, chat)
	if err != nil {
		return nil, err
	}
	add("Characters in the chat:\n", described(characters))
	requests := make([]string, 0, len(asked))
	ids := make([]int64, 0, len(asked))
	for _, m := range asked {
		if request := s.request(ctx, account, m); request != "" {
			requests, ids = append(requests, request), append(ids, m.ID)
		}
	}
	first := recentRequests(requests, contextRoomRunes)
	switch {
	case first == 0:
	case summary != "":
		add("Earlier in the chat, in brief: ", summary)
		// Requests the summary covers don't need repeating.
		first = max(recentRequests(requests, contextRoomRunes-utf8.RuneCountInString(summary)), slices.Index(ids, summaryTo))
	default:
		// The request that opened the chat often holds its brief, so it outlasts those after it.
		if room := contextRoomRunes - utf8.RuneCountInString(requests[0]); room >= contextRoomRunes/2 {
			add("User request in chat: ", requests[0])
			first = 1 + recentRequests(requests[1:], room)
		}
	}
	for _, text := range requests[first:] {
		add("User request in chat: ", text)
	}
	add(chatReply, strings.Join(strings.Fields(reply), " "))
	add("Turned down in the chat:\n", strings.Join(refused, "\n"))
	return parts, nil
}

// recentRequests is where in requests, oldest first, the newest ones that fit room together start.
// Each is kept or left out whole, and the newest always stays.
func recentRequests(requests []string, room int) int {
	first := len(requests)
	for first > 0 {
		room -= utf8.RuneCountInString(requests[first-1])
		if room < 0 && first < len(requests) {
			break
		}
		first--
	}
	return first
}

// request is a person's message on one line with what it attached: its pictures by what they show,
// a short text file whole and any other file by name.
func (s *service) request(ctx context.Context, account int64, m Message) string {
	words := strings.Join(strings.Fields(m.Content), " ")
	var attached []string
	for _, id := range m.Images {
		if picture, err := s.Store.Media(ctx, account, id); err == nil {
			shows := radiance.Line(picture.Caption, 300)
			if shows == "" {
				shows = radiance.Line(h3.Descriptive(picture.Prompt), 300)
			}
			attached = append(attached, strings.TrimSuffix("a picture: "+shows, ": "))
		}
	}
	for _, file := range m.Files {
		if file.MIME != text || file.Size > attachedText {
			attached = append(attached, "the file "+file.Name)
			continue
		}
		short := Message{Files: []File{file}}
		if err := s.withFiles(ctx, account, &short, false); err != nil {
			slog.Warn("Read a chat's attached file", "file", file.ID, "error", err)
		}
		attached = append(attached, "the file "+strings.Join(strings.Fields(short.Content), " "))
	}
	if len(attached) > 0 {
		words = strings.TrimSpace(words + " (attached: " + strings.Join(attached, "; ") + ")")
	}
	return words
}

// trailContext lists an Iterate trail's latest steps, oldest first, up to made, an item of it, or
// all of them for 0: each step's title, or what its prompt says.
func (s *service) trailContext(ctx context.Context, account int64, trail string, made int64) ([]string, error) {
	var steps []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx,
			`SELECT coalesce(nullif(trim(s.title),''), m.prompt) step
			 FROM media m LEFT JOIN sets s ON s.id=m.set_id
			 WHERE m.account_id=?1 AND m.origin_ref=?2 AND (?3=0 OR m.id<=?3) AND m.deleted_at IS NULL AND trim(coalesce(nullif(trim(s.title),''), m.prompt))<>''
			 GROUP BY step ORDER BY min(m.id) DESC LIMIT ?4`,
			account, trail, made, trailSteps)
		if err != nil {
			return err
		}
		steps, err = store.Collect(rows, func(rows *sql.Rows) (step string, err error) {
			err = rows.Scan(&step)
			return "Trail step: " + strings.Join(strings.Fields(step), " "), err
		})
		return err
	})
	slices.Reverse(steps)
	return steps, err
}

// steadyContext sums an item's context up without what changes on its own once a turn ends, so
// ideas written from it are known to be out of date only when what was asked, kept or turned down
// has changed.
func steadyContext(origin string) uint64 {
	sum := fnv.New64a()
	for line := range strings.Lines(origin) {
		if !slices.ContainsFunc([]string{chatTitled, chatReply, "Series / set: ", "Set notes: "}, func(label string) bool { return strings.HasPrefix(line, label) }) {
			_, _ = sum.Write([]byte(line))
		}
	}
	return sum.Sum64()
}

// sourceContext is a writer's context for a draft: where the item it changes, came from or first
// refers to came from, then the person's own direction.
func (s *service) sourceContext(ctx context.Context, account int64, input assistantInput) string {
	id := input.MediaID
	if id == 0 {
		id = input.SourceID
	}
	if id == 0 && len(input.ReferenceIDs) > 0 {
		id = input.ReferenceIDs[0]
	}
	if id == 0 {
		return strings.TrimSpace(input.Context)
	}
	item, err := s.Store.Media(ctx, account, id)
	if err != nil {
		return strings.TrimSpace(input.Context)
	}
	return s.combineContext(ctx, account, item, input.Context)
}

// madeInChat lists the titles of what a chat has made, newest first.
func (s *service) madeInChat(ctx context.Context, account int64, chat string) ([]string, error) {
	var titles []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT s.title FROM sets s JOIN media m ON m.set_id=s.id
			WHERE m.account_id=? AND m.origin='chat' AND m.origin_ref=? AND s.title<>'' GROUP BY s.id ORDER BY s.id DESC LIMIT 20`, account, chat)
		if err != nil {
			return err
		}
		titles, err = store.Collect(rows, func(rows *sql.Rows) (title string, err error) { return title, rows.Scan(&title) })
		return err
	})
	return titles, err
}
