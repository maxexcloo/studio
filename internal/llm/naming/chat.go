package naming

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

var chatTask = prompts.Lines("Title this conversation in at most six words, in Title Case and Australian English spelling, naming what the user is after.",
	prompts.Data("the supplied text"), prompts.JSON(`{"title": "<the title>"}`))

// Chat is a title for a conversation, which model answers, from what the person first asked and the reply to it.
func (n Namer) Chat(ctx context.Context, model, first, reply string, h choosing.Hold) (line string, err error) {
	ctx = asking.WithJob(ctx, "title")
	check := func(reply *struct{ Title string }) string {
		if line = strings.Trim(prompts.MenuText(reply.Title, 160), `"'*#.`); line == "" {
			return `Your reply had no "title".`
		}
		return ""
	}
	messages := []radiance.ChatMessage{{Role: "system", Content: chatTask}, {Role: "user", Content: "User: " + prompts.MenuText(first, 2000) + "\nAssistant: " + prompts.MenuText(reply, 2000)}}
	err = choosing.AfterTurn(ctx, n.Texts, n.Account, model, messages, check, h)
	return line, err
}
