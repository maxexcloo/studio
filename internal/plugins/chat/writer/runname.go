package writer

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var nameInstruction = prompts.Lines(`Name a run of visual generation prompts the person asked for, for their gallery. The title is a short Title Case name for the run, such as its subject, of two to five words; keep a name the person gave. The notes are one sentence on what the run explores and why, from the request. Write both in the person's language.`,
	prompts.JSON(`{"title": "<title>", "notes": "<notes>"}`))

// RunName is a title and notes for a run, from the person's request and its call's prompts.
func (s *Service) RunName(ctx context.Context, a accounts.Account, c wire.Conversation, request string, called []string) (title, notes string, err error) {
	ctx = asking.WithJob(ctx, "run-name")
	ctx = asking.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	given, _ := json.Marshal(called)
	text := "Request: " + prompts.MenuText(request, 2000) + "\nPrompts, as data: " + prompts.MenuText(string(given), 4000)
	ctx, model := s.Texts().Chore(ctx, a, c.Model)
	named, err := choosing.WriteAs(ctx, s.Texts(), a, model, []radiance.ChatMessage{{Role: "system", Content: nameInstruction}, {Role: "user", Content: text}}, func(reply *struct{ Title, Notes string }) string {
		reply.Title = strings.Trim(prompts.MenuText(reply.Title, 80), `"'*#.`)
		if reply.Notes = prompts.MenuText(reply.Notes, 600); reply.Title == "" || reply.Notes == "" {
			return `Your reply needs a "title" and "notes".`
		}
		return ""
	})
	return named.Title, named.Notes, err
}
