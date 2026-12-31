package suggesting

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

var chatTask = prompts.Lines("Suggest two to four short messages the person might send next in this chat, each at most eight words, written as the person speaking to the assistant, in their language.",
	"Make each a different kind of step from where the chat is now; only pictures can be animated.",
	"Each fits all the person has settled on, and is nothing the chat already did or they already asked for or turned down.",
	prompts.Data("the supplied text"), prompts.JSON(`{"next": ["<message>", …]}`))

// Chat is where a conversation has got to: the person's newest request and the reply to it, the tools that called, the
// chat this ends, line by line, and the titles of what it made, newest first. Steering is what the
// person likes, and Unwanted says why a message goes against what they never want, or "".
type Chat struct {
	Request, Reply      string
	Tools, Origin, Made []string
	Steering            string
	Unwanted            func(string) string
}

// Messages are two to four short messages the person might send next in a chat, which the Writer's model answers.
func (w Writer) Messages(ctx context.Context, c Chat, h choosing.Hold) (next []string, err error) {
	ctx = asking.WithJob(ctx, "next-messages")
	origin := c.Origin
	text := "User: " + prompts.MenuText(c.Request, 2000) + "\nAssistant: " + prompts.MenuText(c.Reply, 2000)
	if len(c.Tools) > 0 {
		text += "\nTools the reply called: " + strings.Join(c.Tools, ", ")
	}
	if len(c.Made) > 0 {
		origin = append(slices.Clone(origin), "Already made in the chat, newest first: "+strings.Join(c.Made, "; "))
	}
	text += "\n\nThe chat this exchange ends:\n" + strings.Join(origin, "\n")
	check := func(reply *struct{ Next []string }) string {
		next = next[:0]
		ruled := ""
		for _, line := range reply.Next {
			if line = strings.Trim(prompts.MenuText(line, 80), `"'*#`); line != "" && !slices.Contains(next, line) {
				// Sent, it counts as the person's own words.
				if why := c.Unwanted(line); why != "" {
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
	messages := []radiance.ChatMessage{{Role: "system", Content: chatTask + c.Steering}, {Role: "user", Content: text}}
	err = choosing.AfterTurn(ctx, w.Texts, w.Account, w.Model, messages, check, h)
	return next, err
}
