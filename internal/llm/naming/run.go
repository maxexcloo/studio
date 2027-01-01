package naming

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

var runTask = prompts.Lines(`Name a run of visual generation prompts the person asked for, for their gallery. The title is a short Title Case name for the run, such as its subject, of two to five words; keep a name the person gave. The notes are one sentence on what the run explores and why, from the request. Write both in the person's language.`,
	prompts.JSON(`{"title": "<title>", "notes": "<notes>"}`))

// Run is a title and notes for a run a conversation asked for, which model answers, from the person's request and
// its call's prompts.
func (n Namer) Run(ctx context.Context, model, request string, called []string) (title, notes string, err error) {
	ctx = asking.WithJob(ctx, "run-name")
	given, _ := json.Marshal(called)
	text := "Request: " + prompts.MenuText(request, 2000) + "\nPrompts, as data: " + prompts.MenuText(string(given), 4000)
	ctx, model = n.Texts.Chore(ctx, n.Account, model)
	named, _, err := choosing.WriteAs(ctx, n.Texts, n.Account, model, []radiance.ChatMessage{{Role: "system", Content: runTask}, {Role: "user", Content: text}}, func(reply *struct{ Title, Notes string }) string {
		reply.Title = strings.Trim(prompts.MenuText(reply.Title, 80), `"'*#.`)
		if reply.Notes = prompts.MenuText(reply.Notes, 600); reply.Title == "" || reply.Notes == "" {
			return `Your reply needs a "title" and "notes".`
		}
		return ""
	})
	return named.Title, named.Notes, err
}
