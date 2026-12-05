package dream

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// The tools run Dream's own routes, so a chat and the app share every check.
func (s *service) tools() map[string]plugin.Tool {
	card := `"card":{"type":"integer","description":"The card to judge, undo or annotate."}`
	project := `"id":{"type":"integer","description":"The project."}`
	fields := `"version":{"type":"integer","minimum":1,"description":"update: the version you read."},
"name":{"type":"string","description":"The project's name."},
"brief":{"type":"object","additionalProperties":false,"description":"What the project makes.","properties":{
"description":{"type":"string","description":"The idea, in the user's words."},
"styles":{"type":"string","description":"Looks to favour."},
"avoid":{"type":"string","description":"What to keep out."},
"loras":{"type":"array","items":{"type":"string"},"description":"Favourite LoRAs, best first."}},"required":["description"]},
"constraints":{"type":"object","additionalProperties":false,"description":"Limits the project's cards keep to; an empty list allows any.","properties":{
"models":{"type":"array","items":{"type":"string"},"description":"Allowed model IDs."},
"aspects":{"type":"array","items":{"enum":["landscape","portrait","square"]},"description":"Allowed orientations."},
"resolutions":{"type":"array","items":{"type":"string"},"description":"Allowed sizes as WIDTHxHEIGHT."},
"loras":{"type":"array","items":{"type":"string"},"description":"Allowed LoRAs."},
"noLoras":{"type":"boolean","description":"Run without LoRAs."},
"sound":{"type":"boolean","description":"Videos with or without sound."},
"transparent":{"type":"boolean","description":"Images with or without a transparent background."},
"ranges":{"type":"object","description":"Bounds for steps, cfg, denoise, fps, frames and count.","propertyNames":{"enum":["steps","cfg","denoise","fps","frames","count"]},
"additionalProperties":{"type":"object","additionalProperties":false,"properties":{"min":{"type":"number","description":"Lowest value."},"max":{"type":"number","description":"Highest value."}}}}}},
"person":{"type":"string","description":"A saved person's ID the project's ideas feature."},
"animationTheme":{"type":"string","description":"An Animate theme ID for the project's videos."},
"localTaste":{"type":"boolean","description":"Keep the project's verdicts out of the user's taste."},
"priority":{"type":"integer","minimum":1,"maximum":5,"description":"Weighs the project's share of Dream's project turns."},
"enabled":{"type":"boolean","description":"Whether Dream works on the project."}`
	return map[string]plugin.Tool{
		"dream": {Title: "Dream", Call: s.dreamTool("status", "cards", "inbox"), InputSchema: plugin.Schema(`
"action":{"enum":["status","cards","inbox"],"description":"Read Dream's state, the deck's cards or the Inbox."},
"kind":{"enum":["image","video"],"description":"cards: only this kind."}`, `"action"`),
			Description: "Read the user's Dream state, the cards in their deck and their Inbox suggestions."},
		"dream_action": {Title: "Judge Dream", Mutates: true, Call: s.dreamTool("keep", "love", "pass", "tie", "neither", "winner", "rate", "undo", "notes", "pause", "resume", "accept", "dismiss"),
			InputSchema: plugin.Schema(`
"action":{"enum":["keep","love","pass","tie","neither","winner","rate","undo","notes","pause","resume","accept","dismiss"],"description":"Judge a card, undo a verdict, write notes, pause or resume Dream, or decide an Inbox suggestion."},
`+card+`,
"winner":{"type":"integer","description":"winner: the preferred media ID of a pair."},
"ratings":{"type":"object","additionalProperties":{"type":"number","minimum":-1,"maximum":1},"description":"rate: media ID to a score from -1 to 1, for a set."},
"notes":{"type":"string","description":"notes: the card's notes."},
"proposal":{"type":"integer","description":"accept or dismiss: the Inbox suggestion."}`, `"action"`),
			Description: "Keep, love or pass a Dream card, pick a pair's winner or rate a set, undo, write notes, pause or resume Dream, and accept or dismiss Inbox suggestions."},
		"project": {Title: "Dream Project", Call: s.projectTool("list", "get", "results"), InputSchema: plugin.Schema(`
"action":{"enum":["list","get","results"],"description":"List projects, read one, or read its results."},
`+project+`,
"archived":{"type":"boolean","description":"list: archived projects instead."}`, `"action"`),
			Description: "List the user's Dream projects, read one with its brief and limits, or read its results."},
		"project_edit": {Title: "Edit Dream Project", Mutates: true, Call: s.projectTool("create", "update", "undo"), InputSchema: plugin.Schema(`
"action":{"enum":["create","update","undo"],"description":"Create a project, update one at the version you read, or undo its last change."},
`+project+`,
`+fields, `"action"`),
			Description: "Create or edit a Dream project: its brief, limits, priority, person, animation theme and taste switch; or undo its last change."},
		"delete_project": {Title: "Delete Dream Project", Mutates: true, Destructive: true, MCPOnly: true, Call: s.projectTool("delete"),
			InputSchema: plugin.Schema(project, `"id"`), Description: "Delete a Dream project. Only when the user asks."},
	}
}

func (s *service) dreamTool(actions ...string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		return s.dreamAction(ctx, a, raw, actions)
	}
}

func (s *service) dreamAction(ctx context.Context, a store.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		Action   string            `json:"action"`
		Kind     string            `json:"kind"`
		Card     int64             `json:"card"`
		Winner   int64             `json:"winner"`
		Ratings  map[int64]float64 `json:"ratings"`
		Notes    string            `json:"notes"`
		Proposal int64             `json:"proposal"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(actions) == 1 {
		args.Action = actions[0]
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.ToolError{Message: "Choose " + strings.Join(actions, ", ")}
	}
	card := map[string]string{"id": strconv.FormatInt(args.Card, 10)}
	call := func(handler func(http.ResponseWriter, *http.Request, store.Account), method, path string, values map[string]string, body any) (any, error) {
		return plugin.Invoke(ctx, s.access(handler), a, method, path, values, body)
	}
	switch args.Action {
	case "status":
		return call(s.state, http.MethodGet, "/", nil, nil)
	case "cards":
		return call(s.cards, http.MethodGet, "/?kind="+args.Kind, nil, nil)
	case "keep", "love", "pass", "tie", "neither", "winner", "rate":
		return call(s.verdict, http.MethodPut, "/", card, feedback{Action: args.Action, WinnerID: args.Winner, Ratings: args.Ratings})
	case "undo":
		return call(s.undo, http.MethodDelete, "/", card, nil)
	case "notes":
		return call(s.notes, http.MethodPut, "/", card, map[string]string{"text": args.Notes})
	case "pause", "resume":
		return call(s.pause, http.MethodPost, "/"+args.Action, nil, nil)
	case "inbox":
		return call(s.inbox, http.MethodGet, "/", nil, nil)
	case "accept", "dismiss":
		return call(s.decideProposal, http.MethodPut, "/", map[string]string{"id": strconv.FormatInt(args.Proposal, 10)},
			map[string]string{"action": args.Action})
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action}
}

func (s *service) projectTool(actions ...string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		return s.projectAction(ctx, a, raw, actions)
	}
}

func (s *service) projectAction(ctx context.Context, a store.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		projectInput
		Action   string `json:"action"`
		ID       int64  `json:"id"`
		Archived bool   `json:"archived"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(actions) == 1 {
		args.Action = actions[0]
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.ToolError{Message: "Choose " + strings.Join(actions, ", ")}
	}
	id := map[string]string{"id": strconv.FormatInt(args.ID, 10)}
	call := func(handler func(http.ResponseWriter, *http.Request, store.Account), method, path string, values map[string]string, body any) (any, error) {
		return plugin.Invoke(ctx, s.access(handler), a, method, path, values, body)
	}
	switch args.Action {
	case "list":
		return call(s.projects, http.MethodGet, "/?archived="+strconv.FormatBool(args.Archived), nil, nil)
	case "get":
		return call(s.project, http.MethodGet, "/", id, nil)
	case "results":
		return call(s.projectResults, http.MethodGet, "/", id, nil)
	case "create", "update":
		if !a.Access.Features["dream"] {
			return nil, store.ErrForbidden
		}
		if args.Action == "create" {
			args.ID = 0
		}
		saved, err := s.storeProject(ctx, a.ID, args.ID, args.projectInput, change{by: "chat"})
		if errors.Is(err, plugin.ErrToolArguments) {
			return nil, plugin.ToolError{Message: "Give a project name, brief, valid limits and, for an update, the version you read"}
		}
		return saved, err
	case "undo":
		return call(s.undoProject, http.MethodPost, "/", id, nil)
	case "delete":
		return call(s.archiveProject, http.MethodDelete, "/", id, nil)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action}
}
