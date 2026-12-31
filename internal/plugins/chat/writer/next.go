package writer

import (
	"context"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var nextInstruction = prompts.Lines("Suggest two to four short messages the person might send next in this chat, each at most eight words, written as the person speaking to the assistant, in their language.",
	"Make each a different kind of step from where the chat is now; only pictures can be animated.",
	"Each fits all the person has settled on, and is nothing the chat already did or they already asked for or turned down.",
	prompts.Data("the supplied text"), prompts.JSON(`{"next": ["<message>", …]}`))

// Next is two to four short messages the person might send next under a chat's newest reply, from what
// they asked for, the tools it called, where the chat has got to and the titles of what it made.
func (s *Service) Next(ctx context.Context, a accounts.Account, c wire.Conversation, request, reply string, tools, origin, made []string, h choosing.Hold) (next []string, err error) {
	ctx = asking.WithJob(ctx, "next-messages")
	steering, unwanted, err := s.Writing(ctx, a.ID, "suggestions", append([]string{request}, origin...)...)
	if err != nil {
		slog.Warn("Read taste to suggest next messages", "conversation", c.ID, "error", err)
	}
	text := "User: " + prompts.MenuText(request, 2000) + "\nAssistant: " + prompts.MenuText(reply, 2000)
	if len(tools) > 0 {
		text += "\nTools the reply called: " + strings.Join(tools, ", ")
	}
	if len(made) > 0 {
		origin = append(origin, "Already made in the chat, newest first: "+strings.Join(made, "; "))
	}
	text += "\n\nThe chat this exchange ends:\n" + strings.Join(origin, "\n")
	check := func(reply *struct{ Next []string }) string {
		next = next[:0]
		ruled := ""
		for _, line := range reply.Next {
			if line = strings.Trim(prompts.MenuText(line, 80), `"'*#`); line != "" && !slices.Contains(next, line) {
				// Sent, it counts as the person's own words.
				if why := unwanted(line); why != "" {
					ruled = " " + why
					continue
				}
				next = append(next, line)
			}
		}
		if len(next) < 2 {
			return `Your reply needs two to four messages in "next".` + ruled
		}
		next = next[:min(len(next), 4)]
		return ""
	}
	messages := []radiance.ChatMessage{{Role: "system", Content: nextInstruction + steering}, {Role: "user", Content: text}}
	err = choosing.AfterTurn(ctx, s.Texts(), a, c.Model, messages, check, h)
	return next, err
}
