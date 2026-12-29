package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

var nextInstruction = prompts.Lines("Suggest two to four short messages the person might send next in this chat, each at most eight words, written as the person speaking to the assistant, in their language.",
	"Make each a different kind of step. After pictures or video were made: a variation, a change to them, animating them (only after pictures) and a new direction. Otherwise, natural follow-ups to the reply.",
	"Make each fit the whole chat: its direction, characters and what the person has settled on. Never suggest what the chat already did or made, something the person already asked for, or anything they said no to or turned down.",
	prompts.Data("the supplied text"), prompts.JSON(`{"next": ["<message>", …]}`))

// offerNext offers the person short next messages under a chat's newest reply, unless a later turn,
// such as a queued message's, has begun. A failure leaves none.
func (s *service) offerNext(ctx context.Context, a store.Account, c Conversation, reply string) {
	if now, err := s.lookup(ctx, a.ID, c.ID); err != nil || now.Turn != c.Turn || now.Status == "running" {
		return
	}
	records, err := s.records(ctx, a.ID, c.ID, 0, true)
	if err != nil {
		slog.Warn("Read a chat to suggest next messages", "conversation", c.ID, "error", err)
		return
	}
	var request string
	var tools []string
	for _, m := range slices.Backward(records) {
		if m.Role == "user" && m.Content != "" {
			request = m.Content
			break
		}
		for _, call := range m.Calls {
			tools = append(tools, call.Function.Name)
		}
	}
	if safety.Refused(request) {
		return
	}
	origin, err := s.chatContext(ctx, a.ID, c.ID, 0, 0)
	if err != nil {
		slog.Warn("Read a chat's direction to suggest next messages", "conversation", c.ID, "error", err)
	}
	made, err := s.madeInChat(ctx, a.ID, c.ID)
	if err != nil {
		slog.Warn("Read what a chat made to suggest next messages", "conversation", c.ID, "error", err)
	}
	if len(made) > 0 {
		origin = append(origin, "Already made in the chat, newest first: "+strings.Join(made, "; "))
	}
	steering, err := s.TasteLines(ctx, a.ID, "suggestions")
	if err != nil {
		slog.Warn("Read taste to suggest next messages", "conversation", c.ID, "error", err)
	}
	text := "User: " + assistant.MenuText(request, 2000) + "\nAssistant: " + assistant.MenuText(reply, 2000)
	if len(tools) > 0 {
		text += "\nTools the reply called: " + strings.Join(tools, ", ")
	}
	text += "\n\nThe chat this exchange ends:\n" + strings.Join(origin, "\n")
	var next []string
	check := func(reply *struct{ Next []string }) string {
		next = next[:0]
		for _, line := range reply.Next {
			if line = strings.Trim(assistant.MenuText(line, 80), `"'*#`); line != "" && !slices.Contains(next, line) {
				next = append(next, line)
			}
		}
		if len(next) < 2 {
			return `Your reply needs two to four messages in "next".`
		}
		next = next[:min(len(next), 4)]
		return ""
	}
	messages := []radiance.ChatMessage{{Role: "system", Content: nextInstruction + steering}, {Role: "user", Content: text}}
	if err = afterTurn(ctx, s, a, c, messages, check); err != nil {
		slog.Warn("Suggest next chat messages", "conversation", c.ID, "error", err)
		return
	}
	raw, _ := json.Marshal(next)
	var updated Conversation
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A turn that began meanwhile keeps none.
		updated, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET next=? WHERE id=? AND account_id=? AND turn=? AND status<>'running' RETURNING `+fields,
			string(raw), c.ID, a.ID, c.Turn))
		return err
	})
	if err == nil {
		s.changed(a.ID, updated)
	} else if !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Save next chat messages", "conversation", c.ID, "error", err)
	}
}
