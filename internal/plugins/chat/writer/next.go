package writer

import (
	"context"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var nextInstruction = prompts.Lines("Suggest two to four short messages the person might send next in this chat, each at most eight words, written as the person speaking to the assistant, in their language.",
	"Make each a different kind of step. After pictures or video were made: a variation, a change to them, animating them (only after pictures) and a new direction. Otherwise, natural follow-ups to the reply.",
	"Make each fit the whole chat: its direction, characters and what the person has settled on. Never suggest what the chat already did or made, something the person already asked for, or anything they said no to or turned down.",
	prompts.Data("the supplied text"), prompts.JSON(`{"next": ["<message>", …]}`))

// Next is two to four short messages the person might send next under a chat's newest reply, from what
// they asked for, the tools it called, where the chat has got to and the titles of what it made.
func (s *Service) Next(ctx context.Context, a accounts.Account, c wire.Conversation, request, reply string, tools, origin, made []string, h Hold) (next []string, err error) {
	steering, err := s.TasteLines(ctx, a.ID, "suggestions")
	if err != nil {
		slog.Warn("Read taste to suggest next messages", "conversation", c.ID, "error", err)
	}
	text := "User: " + assistant.MenuText(request, 2000) + "\nAssistant: " + assistant.MenuText(reply, 2000)
	if len(tools) > 0 {
		text += "\nTools the reply called: " + strings.Join(tools, ", ")
	}
	if len(made) > 0 {
		origin = append(origin, "Already made in the chat, newest first: "+strings.Join(made, "; "))
	}
	text += "\n\nThe chat this exchange ends:\n" + strings.Join(origin, "\n")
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
	err = afterTurn(ctx, s, a, c, messages, check, h)
	return next, err
}
