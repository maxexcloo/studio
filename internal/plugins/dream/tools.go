package dream

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// The tools run Dream's own routes, so a chat and the app share every check.
func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"dream": {Title: "Dream", Mutates: true, Call: s.dreamTool, InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["status","cards","keep","love","pass","tie","neither","winner","rate","undo","notes","pause","resume","inbox","accept","dismiss"]},
"kind":{"enum":["image","video"],"description":"cards: only this kind."},
"card":{"type":"integer","description":"The card to judge, undo or annotate."},
"winner":{"type":"integer","description":"winner: the preferred media id of a pair."},
"ratings":{"type":"object","additionalProperties":{"type":"number","minimum":-1,"maximum":1},"description":"rate: media id to a score from -1 to 1, for a set."},
"notes":{"type":"string"},
"proposal":{"type":"integer","description":"accept or dismiss: the Inbox suggestion."}},"required":["action"]}`),
			Description: "Use the user's Dream deck: read status and cards, keep, love or pass a card, pick a pair's winner or rate a set, undo, write notes, pause or resume Dream, and accept or dismiss Inbox suggestions."},
		"dream_project": {Title: "Dream Project", Mutates: true, Call: s.projectTool, InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["list","get","results","create","update","undo","delete"]},
"id":{"type":"integer"},
"version":{"type":"integer","minimum":1,"description":"update: the version you read."},
"name":{"type":"string"},
"brief":{"type":"object","additionalProperties":false,"properties":{"description":{"type":"string"},"styles":{"type":"string"},"avoid":{"type":"string"},
"loras":{"type":"array","items":{"type":"string"},"description":"Favourite LoRAs, best first."}},"required":["description"]},
"constraints":{"type":"object","additionalProperties":false,"description":"Limits the project's cards keep to; an empty list allows any.","properties":{
"models":{"type":"array","items":{"type":"string"}},
"aspects":{"type":"array","items":{"enum":["landscape","portrait","square"]}},
"resolutions":{"type":"array","items":{"type":"string","description":"WIDTHxHEIGHT"}},
"loras":{"type":"array","items":{"type":"string"}},
"noLoras":{"type":"boolean"},
"sound":{"type":"boolean"},
"transparent":{"type":"boolean"},
"ranges":{"type":"object","description":"Bounds for steps, cfg, denoise, fps, frames and count.","propertyNames":{"enum":["steps","cfg","denoise","fps","frames","count"]},
"additionalProperties":{"type":"object","additionalProperties":false,"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}}},
"person":{"type":"string","description":"A saved person's id the project's ideas feature."},
"animationTheme":{"type":"string","description":"An Animate theme id for the project's videos."},
"localTaste":{"type":"boolean","description":"Keep the project's verdicts out of the user's taste."},
"priority":{"type":"integer","minimum":1,"maximum":5,"description":"Weighs the project's share of Dream's project turns."},
"enabled":{"type":"boolean"},
"archived":{"type":"boolean","description":"list: archived projects."}},"required":["action"]}`),
			Description: "List, read, create, edit, undo or delete the user's Dream projects: their briefs, limits, priority, person, animation theme and taste switch; or read a project's results."},
	}
}

func (s *service) dreamTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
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

func (s *service) projectTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		projectInput
		Action   string `json:"action"`
		ID       int64  `json:"id"`
		Archived bool   `json:"archived"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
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
