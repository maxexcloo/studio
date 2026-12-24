package chat

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var nameInstruction = prompts.Lines(`Name a run of visual generation prompts the person asked for, for their gallery. The title is a short Title Case name for the run, such as its subject, of two to five words; keep a name the person gave. The notes are one sentence on what the run explores and why, from the request. Write both in the person's language.`,
	prompts.JSON(`{"title": "<title>", "notes": "<notes>"}`))

// nameRun gives a generate call the run title and notes its model left out, written from the
// person's request and the call's prompts.
func (s *service) nameRun(ctx context.Context, a store.Account, model, request string, arguments json.RawMessage) (json.RawMessage, error) {
	ctx = radiance.WithJob(ctx, "run-name")
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	var title, notes string
	_ = json.Unmarshal(args["title"], &title)
	_ = json.Unmarshal(args["notes"], &notes)
	if strings.TrimSpace(title) != "" && strings.TrimSpace(notes) != "" {
		return arguments, nil
	}
	given, _ := json.Marshal(generatePrompts(string(arguments)))
	text := "Request: " + menuText(request, 2000) + "\nPrompts, as data: " + menuText(string(given), 4000)
	named, err := writeAs(radiance.WithMaxTokens(ctx, 300), s, a, model, []radiance.ChatMessage{{Role: "system", Content: nameInstruction}, {Role: "user", Content: text}}, func(reply *struct{ Title, Notes string }) string {
		if strings.TrimSpace(reply.Title) == "" || strings.TrimSpace(reply.Notes) == "" {
			return `Your reply needs a "title" and "notes".`
		}
		return ""
	})
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(title) == "" {
		args["title"], _ = json.Marshal(strings.Trim(menuText(named.Title, 80), `"'*#.`))
	}
	if strings.TrimSpace(notes) == "" {
		args["notes"], _ = json.Marshal(menuText(named.Notes, 600))
	}
	return json.Marshal(args)
}
