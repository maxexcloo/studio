package shares

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"html"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/frontend"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const chatNotFound = "Chat not found"

// chatLink is a shared chat's one link. URL is empty for a link Studio can't sign again.
type chatLink struct {
	ChatID    string `json:"chatId"`
	Title     string `json:"title"`
	CreatedAt int64  `json:"createdAt"`
	URL       string `json:"url,omitempty"`
}

// chats lists the account's shared chats.
func (s *service) chats(ctx context.Context, a store.Account, _ plugin.None) ([]chatLink, error) {
	links := []chatLink{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if s.Chats.Conversations == nil {
			return nil
		}
		rows, err := tx.QueryContext(ctx, `SELECT chat_id,title,created_at,id,salt,token_hash FROM shares_chats WHERE account_id=? ORDER BY created_at DESC,chat_id`, a.ID)
		if err != nil {
			return err
		}
		all, err := store.Collect(rows, func(rows *sql.Rows) (link chatLink, err error) {
			var signed share
			err = rows.Scan(&link.ChatID, &link.Title, &link.CreatedAt, &signed.ID, &signed.salt, &signed.hash)
			link.URL = s.signed(signed)
			return link, err
		})
		if err != nil {
			return err
		}
		ids := make([]string, len(all))
		for i, link := range all {
			ids[i] = link.ChatID
		}
		kept, err := s.Chats.Conversations(ctx, tx, a.ID, ids)
		exists := map[string]bool{}
		for _, c := range kept {
			exists[c.ID] = true
		}
		for _, link := range all {
			if exists[link.ChatID] {
				links = append(links, link)
			}
		}
		return err
	})
	return links, plugin.Missing(err, chatNotFound)
}

type chatRef struct {
	ID string `json:"-" path:"chat"`
}

// chatChange is a chat whose link was made, brought up to date or revoked.
type chatChange struct {
	ChatID string `json:"chatId"`
}

var chatChanged = events.Of[chatChange]("shares.chat.changed")

// shareChat gives a chat its public link, or brings the link it has up to the chat as it shows now.
func (s *service) shareChat(ctx context.Context, a store.Account, in chatRef) (chatLink, error) {
	link := chatLink{ChatID: in.ID, CreatedAt: time.Now().UnixMilli()}
	made := share{ID: rand.Text()}
	token := rand.Text() + rand.Text()
	if s.key != nil {
		made.salt = rand.Text()
		token = s.token(made)
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if s.Chats.Thread == nil {
			return sql.ErrNoRows
		}
		title, messages, err := s.Chats.Thread(ctx, tx, a.ID, link.ChatID)
		if err != nil {
			return err
		}
		shown, err := s.show(ctx, tx, a.ID, link.ChatID, messages)
		if err != nil {
			return err
		}
		if len(shown) == 0 {
			return plugin.InputError("This chat has no messages to share")
		}
		list, err := json.Marshal(messages)
		if err != nil {
			return err
		}
		var kept share
		if err := tx.QueryRowContext(ctx, `INSERT INTO shares_chats(chat_id,account_id,id,token_hash,salt,title,messages,created_at) VALUES (?,?,?,?,?,?,?,?)
			ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title,messages=excluded.messages RETURNING title,created_at,id,salt,token_hash`,
			link.ChatID, a.ID, made.ID, store.TokenHash(token), made.salt, title, string(list), link.CreatedAt).
			Scan(&link.Title, &link.CreatedAt, &kept.ID, &kept.salt, &kept.hash); err != nil {
			return err
		}
		link.URL = s.signed(kept)
		if kept.ID == made.ID {
			link.URL = s.url(token)
		}
		return nil
	})
	if err == nil {
		chatChanged.Publish(s.Publish, a.ID, chatChange{link.ChatID})
	}
	return link, plugin.Missing(err, chatNotFound)
}

func (s *service) revokeChat(ctx context.Context, a store.Account, in chatRef) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `DELETE FROM shares_chats WHERE chat_id=? AND account_id=? RETURNING chat_id`, in.ID, a.ID).Scan(&in.ID)
	})
	if err == nil {
		chatChanged.Publish(s.Publish, a.ID, chatChange{in.ID})
	}
	return plugin.None{}, plugin.Missing(err, chatNotFound)
}

// chatDeleted removes a deleted chat's link.
func (s *service) chatDeleted(account int64, payload any) {
	deleted := payload.(store.Removed)
	s.mu.Lock()
	if s.stopping || s.Context.Err() != nil {
		s.mu.Unlock()
		return
	}
	s.wg.Go(func() {
		if err := s.Store.Write(s.Context, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(s.Context, `DELETE FROM shares_chats WHERE account_id=? AND chat_id=?`, account, deleted.ID)
			return err
		}); err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("Shares could not remove a deleted chat's link", "error", err)
		}
	})
	s.mu.Unlock()
}

func (s *service) chatTool(ctx context.Context, a store.Account, action, chat string) (any, error) {
	switch {
	case action == "list":
		return s.chats(ctx, a, plugin.None{})
	case action == "create" && chat != "":
		return s.shareChat(ctx, a, chatRef{chat})
	case action == "revoke" && chat != "":
		return s.revokeChat(ctx, a, chatRef{chat})
	case action == "create" || action == "revoke":
		return nil, plugin.ToolError{Message: "Give id or chat"}
	}
	return nil, plugin.Choose([]string{"list", "create", "revoke"})
}

// sharedChat is what a chat's page shows.
type sharedChat struct {
	Title    string          `json:"title"`
	Messages []sharedMessage `json:"messages"`
}

type sharedMessage struct {
	Role  string       `json:"role"`
	Text  string       `json:"text"`
	Media []sharedItem `json:"media"`
}

type sharedItem struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	item   store.Media
}

// snapshot is what a chat's link shares: the chat and the messages it had.
type snapshot struct {
	account     int64
	chat, title string
	messages    []plugin.ThreadMessage
}

// snapshot reads a chat's link while its owner's account is available.
func (s *service) snapshot(ctx context.Context, tx *sql.Tx, token string) (link snapshot, err error) {
	var list []byte
	if s.Chats.Said == nil {
		return link, sql.ErrNoRows
	}
	if err := tx.QueryRowContext(ctx, `SELECT account_id,chat_id,title,messages FROM shares_chats WHERE token_hash=?
		AND EXISTS (SELECT 1 FROM accounts WHERE id=shares_chats.account_id AND disabled=0 AND deleted=0)`,
		store.TokenHash(token)).Scan(&link.account, &link.chat, &link.title, &list); err != nil {
		return link, err
	}
	return link, json.Unmarshal(list, &link.messages)
}

// show reads what those of messages the chat still holds show, with their items still in the gallery.
func (s *service) show(ctx context.Context, tx *sql.Tx, account int64, chat string, messages []plugin.ThreadMessage) ([]sharedMessage, error) {
	said, err := s.Chats.Said(ctx, tx, account, chat, messages)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for _, m := range said {
		ids = append(ids, m.Media...)
	}
	byID, err := store.MediaByID(ctx, tx, account, ids)
	var shown []sharedMessage
	for _, m := range said {
		message := sharedMessage{Role: m.Role, Text: m.Text, Media: []sharedItem{}}
		for _, id := range m.Media {
			if item, ok := byID[id]; ok && !item.Hidden {
				message.Media = append(message.Media, sharedItem{id, item.Kind, item.Width, item.Height, item})
			}
		}
		if message.Text != "" || len(message.Media) > 0 {
			shown = append(shown, message)
		}
	}
	return shown, err
}

// chat reads all a chat's link shows, which is no page at all once nothing is left of it.
func (s *service) chat(ctx context.Context, token string) (shown sharedChat, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		link, err := s.snapshot(ctx, tx, token)
		if err != nil {
			return err
		}
		shown.Title = link.title
		shown.Messages, err = s.show(ctx, tx, link.account, link.chat, link.messages)
		if err == nil && len(shown.Messages) == 0 {
			err = sql.ErrNoRows
		}
		return err
	})
	return shown, err
}

// chatTitle reads the title of a chat whose link still shows something, reading only as many of its
// messages as it takes to find that out.
func (s *service) chatTitle(ctx context.Context, token string) (title string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		link, err := s.snapshot(ctx, tx, token)
		if err != nil {
			return err
		}
		title = link.title
		for some := range slices.Chunk(link.messages, 20) {
			if shown, err := s.show(ctx, tx, link.account, link.chat, some); err != nil || len(shown) > 0 {
				return err
			}
		}
		return sql.ErrNoRows
	})
	return title, err
}

// chatItem reads one item a chat's link shows, by the messages that name it alone.
func (s *service) chatItem(ctx context.Context, token string, id int64) (item store.Media, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		link, err := s.snapshot(ctx, tx, token)
		if err != nil {
			return err
		}
		var naming []plugin.ThreadMessage
		for _, m := range link.messages {
			if slices.Contains(m.Media, id) {
				naming = append(naming, plugin.ThreadMessage{ID: m.ID, Media: []int64{id}})
			}
		}
		shown, err := s.show(ctx, tx, link.account, link.chat, naming)
		if err != nil {
			return err
		}
		for _, m := range shown {
			if len(m.Media) > 0 {
				item = m.Media[0].item
				return nil
			}
		}
		return sql.ErrNoRows
	})
	return item, err
}

func (s *service) publicChat(w http.ResponseWriter, r *http.Request) {
	unlisted(w)
	w.Header().Set("Cache-Control", "no-store")
	shown, err := s.chat(r.Context(), r.PathValue("token"))
	if plugin.Respond(w, err, chatNotFound) {
		plugin.JSON(w, http.StatusOK, shown)
	}
}

// gonePage is what any link that opens nothing shows, the same whatever the cause, so it tells
// nothing of what was there.
const gonePage = `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>This Link No Longer Works · Studio</title>
<meta name="referrer" content="no-referrer">
</head>
<body><main><h1>This Link No Longer Works</h1>
<p>Ask whoever sent it for a new one.</p>
</main></body></html>`

// showChat writes a chat's page, a small part of the web app that reads the chat through its link,
// or says the link opens nothing.
func (s *service) showChat(w http.ResponseWriter, r *http.Request, token string) {
	title, err := s.chatTitle(r.Context(), token)
	if errors.Is(err, sql.ErrNoRows) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, gonePage)
		return
	}
	if !plugin.Respond(w, err, notFound) {
		return
	}
	page, err := fs.ReadFile(frontend.Files, "share.html")
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		return
	}
	if title != "" {
		page = bytes.Replace(page, []byte("<title>"), []byte("<title>"+html.EscapeString(title)+" · "), 1)
	}
	_, _ = w.Write(page)
}
