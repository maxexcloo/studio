package shares

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"html"
	"io/fs"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/frontend"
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
func (s *service) chats(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var links []chatLink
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
	if plugin.Respond(w, err, chatNotFound) {
		plugin.JSON(w, http.StatusOK, append([]chatLink{}, links...))
	}
}

// shareChat gives a chat its public link, or brings the link it has up to the chat as it shows now.
func (s *service) shareChat(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx, link := r.Context(), chatLink{ChatID: r.PathValue("chat"), CreatedAt: time.Now().UnixMilli()}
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
		if len(messages) == 0 {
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
	if plugin.Respond(w, err, chatNotFound) {
		s.Publish(a.ID, "chat.changed", map[string]string{"chatId": link.ChatID})
		plugin.JSON(w, http.StatusCreated, link)
	}
}

func (s *service) revokeChat(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx, chat := r.Context(), r.PathValue("chat")
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `DELETE FROM shares_chats WHERE chat_id=? AND account_id=? RETURNING chat_id`, chat, a.ID).Scan(&chat)
	})
	if plugin.Respond(w, err, chatNotFound) {
		s.Publish(a.ID, "chat.changed", map[string]string{"chatId": chat})
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *service) chatTool(ctx context.Context, a store.Account, action, chat string) (any, error) {
	values := map[string]string{"chat": chat}
	switch {
	case action == "list":
		return plugin.Invoke(ctx, s.chats, a, http.MethodGet, "/", nil, nil)
	case action == "create" && chat != "":
		return plugin.Invoke(ctx, s.shareChat, a, http.MethodPost, "/", values, nil)
	case action == "revoke" && chat != "":
		return plugin.Invoke(ctx, s.revokeChat, a, http.MethodDelete, "/", values, nil)
	case action == "create" || action == "revoke":
		return nil, plugin.ToolError{Message: "give id or chat"}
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

// chat reads what a chat's link shows while the chat and its owner's account are available: those
// of the messages it shared that the chat still holds, with their items still in the gallery.
func (s *service) chat(ctx context.Context, token string) (shown sharedChat, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		var account int64
		var chat, list string
		if s.Chats.Said == nil {
			return sql.ErrNoRows
		}
		if err := tx.QueryRowContext(ctx, `SELECT account_id,chat_id,title,messages FROM shares_chats WHERE token_hash=?
			AND EXISTS (SELECT 1 FROM accounts WHERE id=shares_chats.account_id AND disabled=0 AND deleted=0)`,
			store.TokenHash(token)).Scan(&account, &chat, &shown.Title, &list); err != nil {
			return err
		}
		var messages []int64
		if err := json.Unmarshal([]byte(list), &messages); err != nil {
			return err
		}
		said, err := s.Chats.Said(ctx, tx, account, chat, messages)
		if err != nil {
			return err
		}
		if len(said) == 0 {
			return sql.ErrNoRows
		}
		var ids []int64
		for _, m := range said {
			ids = append(ids, m.Media...)
		}
		byID, err := store.MediaByID(ctx, tx, account, ids)
		shown.Messages = []sharedMessage{}
		for _, m := range said {
			message := sharedMessage{Role: m.Role, Text: m.Text, Media: []sharedItem{}}
			for _, id := range m.Media {
				if item, ok := byID[id]; ok && !item.Hidden {
					message.Media = append(message.Media, sharedItem{id, item.Kind, item.Width, item.Height, item})
				}
			}
			if message.Text != "" || len(message.Media) > 0 {
				shown.Messages = append(shown.Messages, message)
			}
		}
		return err
	})
	return shown, err
}

// chatItem reads one item a chat's link shows.
func (s *service) chatItem(ctx context.Context, token string, id int64) ([]store.Media, error) {
	shown, err := s.chat(ctx, token)
	for _, m := range shown.Messages {
		for _, item := range m.Media {
			if item.ID == id {
				return []store.Media{item.item}, err
			}
		}
	}
	if err == nil {
		err = sql.ErrNoRows
	}
	return nil, err
}

func (s *service) publicChat(w http.ResponseWriter, r *http.Request) {
	unlisted(w)
	shown, err := s.chat(r.Context(), r.PathValue("token"))
	if plugin.Respond(w, err, chatNotFound) {
		plugin.JSON(w, http.StatusOK, shown)
	}
}

// showChat writes a chat's page, a small part of the web app that reads the chat through its link.
func (s *service) showChat(w http.ResponseWriter, r *http.Request, token string) {
	shown, err := s.chat(r.Context(), token)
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
	_, _ = w.Write(bytes.Replace(page, []byte("<title>"), []byte("<title>"+html.EscapeString(shown.Title)+" · "), 1))
}
