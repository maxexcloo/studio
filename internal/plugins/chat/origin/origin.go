package origin

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

const (
	// contextRoomRunes is how much of what was asked in a chat its writers read. Past it the oldest
	// requests are left out whole, for the chat's own summary where it has one.
	contextRoomRunes = 6000
	// attachedText is the longest attached text file writers read whole; a longer one is only named.
	attachedText = 4000
	// turnedDown is how many of a chat's latest disliked results writers are told of.
	turnedDown = 8
	// followUps and followUpRunes bound the messages after a result its writers read, the first ones
	// after it, and how much of each.
	followUps     = 4
	followUpRunes = 400
)

// Origin is what Chat knows of an item whose origin is a chat or an Iterate trail, for
// domains.Chats.
func (s *Service) Origin(ctx context.Context, account int64, item, origin items.Media) []string {
	var parts []string
	var err error
	switch {
	case origin.Origin == "chat" && origin.OriginRef != "":
		parts, err = s.Direction(ctx, account, origin.OriginRef, item.ID, origin.ID)
	case strings.HasPrefix(origin.OriginRef, "trail:"):
		parts, err = s.TrailContext(ctx, account, origin.OriginRef, origin.ID)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Read where an item came from", "media", item.ID, "error", err)
	}
	return parts
}

// Direction is a chat's direction for a writer: its instructions, its characters, what was asked
// on the way to made, a result of the chat, or to now for 0, the reply that made it, what the person
// said next and the results they turned down but item.
func (s *Service) Direction(ctx context.Context, account int64, chat string, item, made int64) ([]string, error) {
	var led conversations.Led
	var refused []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if led, err = conversations.LedTo(ctx, tx, account, chat, made, followUps); err != nil {
			return err
		}
		// A prompt counts as turned down only when none of its results was kept.
		rows, err := tx.QueryContext(ctx, `SELECT prompt,max(issue) FROM media WHERE account_id=? AND origin='chat' AND origin_ref=? AND prompt<>''
			GROUP BY prompt HAVING min(verdict='hide') AND NOT max(id=?) ORDER BY max(id) DESC LIMIT ?`, account, chat, item, turnedDown)
		if err != nil {
			return err
		}
		refused, err = database.Collect(rows, func(rows *sql.Rows) (string, error) {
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
	add(assistant.ChatTitled, led.Title)
	add("Chat direction: ", led.Instructions)
	characters, err := s.conversations.Kept(ctx, account, chat)
	if err != nil {
		return nil, err
	}
	add("Characters in the chat:\n", assistant.Described(characters))
	requests := make([]string, 0, len(led.Asked))
	ids := make([]int64, 0, len(led.Asked))
	for _, m := range led.Asked {
		if request := s.request(ctx, account, m); request != "" {
			requests, ids = append(requests, request), append(ids, m.ID)
		}
	}
	first := recentRequests(requests, contextRoomRunes)
	switch {
	case first == 0:
	case led.Summary != "":
		add("Earlier in the chat, in brief: ", led.Summary)
		// Requests the summary covers don't need repeating.
		first = max(recentRequests(requests, contextRoomRunes-utf8.RuneCountInString(led.Summary)), slices.Index(ids, led.SummaryTo))
	default:
		// The request that opened the chat often holds its brief, so it outlasts those after it.
		if room := contextRoomRunes - utf8.RuneCountInString(requests[0]); room >= contextRoomRunes/2 {
			add(plugin.ChatAsked, requests[0])
			first = 1 + recentRequests(requests[1:], room)
		}
	}
	for _, text := range requests[first:] {
		add(plugin.ChatAsked, text)
	}
	add(assistant.ChatReply, strings.Join(strings.Fields(led.Reply), " "))
	for _, m := range led.Followed {
		add(plugin.ChatFollowed, radiance.Line(s.request(ctx, account, m), followUpRunes))
	}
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
func (s *Service) request(ctx context.Context, account int64, m wire.Message) string {
	words := strings.Join(strings.Fields(m.Content), " ")
	var attached []string
	for _, id := range m.Images {
		if picture, err := s.Store.Items.Media(ctx, account, id); err == nil {
			shows := radiance.Line(picture.Caption, 300)
			if shows == "" {
				shows = radiance.Line(h3.Descriptive(picture.Prompt), 300)
			}
			attached = append(attached, strings.TrimSuffix("a picture: "+shows, ": "))
		}
	}
	for _, file := range m.Files {
		if file.MIME != files.Text || file.Size > attachedText {
			attached = append(attached, "the file "+file.Name)
			continue
		}
		short := wire.Message{Files: []wire.File{file}}
		if err := s.files.AddTo(ctx, account, &short, false); err != nil {
			slog.Warn("Read a chat's attached file", "file", file.ID, "error", err)
		}
		attached = append(attached, "the file "+strings.Join(strings.Fields(short.Content), " "))
	}
	if len(attached) > 0 {
		words = strings.TrimSpace(words + " (attached: " + strings.Join(attached, "; ") + ")")
	}
	return words
}

// Made lists the titles of what a chat has made, newest first.
func (s *Service) Made(ctx context.Context, account int64, chat string) ([]string, error) {
	var titles []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT s.title FROM sets s JOIN media m ON m.set_id=s.id
			WHERE m.account_id=? AND m.origin='chat' AND m.origin_ref=? AND s.title<>'' GROUP BY s.id ORDER BY s.id DESC LIMIT 20`, account, chat)
		if err != nil {
			return err
		}
		titles, err = database.Collect(rows, func(rows *sql.Rows) (title string, err error) { return title, rows.Scan(&title) })
		return err
	})
	return titles, err
}
