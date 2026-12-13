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
"resolutions":{"type":"object","additionalProperties":false,"description":"Allowed sizes as WIDTHxHEIGHT for each kind.","properties":{
"image":{"type":"array","items":{"type":"string"},"description":"Allowed image sizes."},
"video":{"type":"array","items":{"type":"string"},"description":"Allowed video sizes."}}},
"loras":{"type":"array","items":{"type":"string"},"description":"Allowed LoRAs."},
"noLoras":{"type":"boolean","description":"Run without LoRAs."},
"transparent":{"type":"boolean","description":"Images with or without a transparent background."},
"ranges":{"type":"object","description":"Bounds for steps, cfg, seconds and count.","propertyNames":{"enum":["steps","cfg","seconds","count"]},
"additionalProperties":{"type":"object","additionalProperties":false,"properties":{"min":{"type":"number","description":"Lowest value."},"max":{"type":"number","description":"Highest value."}}}}}},
"person":{"type":"string","description":"A saved person's ID the project's ideas feature."},
"animationTheme":{"type":"string","description":"An Animate theme ID for the project's videos."},
"localTaste":{"type":"boolean","description":"Keep the project's verdicts out of the user's taste."},
"favoured":{"type":"boolean","description":"Give the project twice its share of Dream's project turns."},
"enabled":{"type":"boolean","description":"Whether Dream works on the project."}`
	return map[string]plugin.Tool{
		"dream": {Title: "Dream", Call: s.dreamTool("status", "cards", "inbox"), InputSchema: plugin.Schema(`
"action":{"enum":["status","cards","inbox"],"description":"Read Dream's state, the deck's cards or the Inbox."},
"kind":{"enum":["image","video"],"description":"cards: only this kind."}`, `"action"`),
			Description: "Read the user's Dream state, the cards in their deck and their Inbox suggestions."},
		"judge_dream": {Title: "Judge Dream", Mutates: true, Call: s.dreamTool("keep", "like", "dislike", "tie", "neither", "winner", "rate", "more", "undo", "notes", "pause", "resume", "accept", "dismiss", "clear_inbox", "settings"),
			InputSchema: plugin.Schema(`
"action":{"enum":["keep","like","dislike","tie","neither","winner","rate","more","undo","notes","pause","resume","accept","dismiss","clear_inbox","settings"],"description":"Judge a card, keep it and steer Dream's next ideas toward it (more), undo a verdict, write notes, pause or resume Dream, decide an Inbox suggestion or clear the Inbox, or change the user's Dream settings."},
`+card+`,
"reason":{"enum":["taste","similar","glitch","skip"],"description":"dislike or neither: why. taste and skip teach taste; similar and glitch only discard."},
"settings":{"type":"object","description":"settings: the fields of status's settings to change; others keep their value."},
"media":{"type":"integer","description":"more: the kept member of a pair or set to steer toward."},
"winner":{"type":"integer","description":"winner: the preferred media ID of a pair."},
"ratings":{"type":"object","additionalProperties":{"type":"number","minimum":-1,"maximum":1},"description":"rate: media ID to a score from -1 to 1, for a set."},
"notes":{"type":"string","description":"notes: the card's notes."},
"proposal":{"type":"integer","description":"accept or dismiss: the Inbox suggestion."}`, `"action"`),
			Description: "Keep, like or dislike a Dream card with a reason, pick a pair's winner or rate a set, undo, write notes, pause or resume Dream, accept, dismiss or clear Inbox suggestions, and change the user's Dream settings."},
		"dream_policy": {Title: "Dream Policy", Admin: true, Call: s.policyTool(false), InputSchema: plugin.Schema("", ""),
			Description: "Read Dream's policy for everyone: daily image and video limits, the unseen limit and hard ceiling, the on/off override and the idle and switch delays."},
		"set_dream_policy": {Title: "Change Dream Policy", Admin: true, Mutates: true, Call: s.policyTool(true), InputSchema: plugin.Schema(`
"imageLimit":{"type":"integer","minimum":0,"maximum":10000,"description":"Daily Dream images per account."},
"videoLimit":{"type":"integer","minimum":0,"maximum":10000,"description":"Daily Dream videos per account."},
"unseenLimit":{"type":"integer","minimum":0,"maximum":2000,"description":"Pause each kind after this many unseen cards; 0 for none."},
"hardCeiling":{"type":"boolean","description":"Stop at the daily limits even when an account resets them."},
"override":{"enum":["","on","off"],"description":"Force Dream on or off for everyone; empty leaves each account's choice."},
"imageIdleMinutes":{"type":"integer","minimum":0,"maximum":120,"description":"Idle minutes before Dream makes images."},
"imageSwitchMinutes":{"type":"integer","minimum":0,"maximum":120,"description":"Minutes before Dream switches from images."},
"videoIdleMinutes":{"type":"integer","minimum":0,"maximum":120,"description":"Idle minutes before Dream makes videos."},
"version":{"type":"integer","minimum":0,"description":"The version dream_policy returned."}`, `"version"`),
			Description: "Change Dream's policy for everyone. Read dream_policy first; fields not given keep their value. Only when asked."},
		"dream_variations": {Title: "Dream Variations", Generates: true, Mutates: true, Call: s.dreamTool("variations"), InputSchema: plugin.Schema(card+`,
"media":{"type":"integer","description":"The kept member of a pair or set to vary."},
"count":{"type":"integer","minimum":1,"maximum":8,"description":"How many new seeds to queue."}`, `"card","count"`),
			Description: "Keep a Dream card's result and queue new seeds of it, which join the user's gallery as they finish."},
		"project": {Title: "Dream Project", Call: s.projectTool("list", "get", "results"), InputSchema: plugin.Schema(`
"action":{"enum":["list","get","results"],"description":"List projects, read one, or read its results."},
`+project+`,
"archived":{"type":"boolean","description":"list: archived projects instead."}`, `"action"`),
			Description: "List the user's Dream projects, read one with its brief and limits, or read its results."},
		"edit_project": {Title: "Edit Dream Project", Mutates: true, Call: s.projectTool("create", "update", "undo"), InputSchema: plugin.Schema(`
"action":{"enum":["create","update","undo"],"description":"Create a project, update one at the version you read, or undo its last change."},
`+project+`,
`+fields, `"action"`),
			Description: "Create or edit a Dream project: its brief, limits, person, animation theme, favoured and taste switches; or undo its last change."},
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
		Media    int64             `json:"media"`
		Count    int               `json:"count"`
		Reason   string            `json:"reason"`
		Settings json.RawMessage   `json:"settings"`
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
	case "keep", "like", "dislike", "tie", "neither", "winner", "rate":
		return call(s.verdict, http.MethodPut, "/", card, feedback{Action: args.Action, WinnerID: args.Winner, Ratings: args.Ratings, Reason: args.Reason})
	case "more":
		return call(s.more, http.MethodPost, "/", card, map[string]int64{"mediaId": args.Media})
	case "variations":
		return call(s.variations, http.MethodPost, "/", card, map[string]int64{"mediaId": args.Media, "count": int64(args.Count)})
	case "undo":
		return call(s.undo, http.MethodDelete, "/", card, nil)
	case "notes":
		return call(s.notes, http.MethodPut, "/", card, map[string]string{"text": args.Notes})
	case "pause", "resume":
		return call(s.pause, http.MethodPost, "/"+args.Action, nil, nil)
	case "inbox":
		return call(s.inbox, http.MethodGet, "/", nil, nil)
	case "clear_inbox":
		return call(s.clearInbox, http.MethodPost, "/", nil, map[string]string{})
	case "settings":
		return call(s.configure, http.MethodPut, "/", nil, args.Settings)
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
			return nil, store.FeatureError("dream")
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

// policyTool reads Dream's policy or changes the fields given, through the policy routes.
func (s *service) policyTool(write bool) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		current, err := plugin.Invoke(ctx, s.getPolicy, a, http.MethodGet, "/", nil, nil)
		if err != nil || !write {
			return current, err
		}
		var args versionedPolicy
		data, _ := json.Marshal(current)
		if err := json.Unmarshal(data, &args.policy); err != nil {
			return nil, err
		}
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		if args.Version == nil {
			return nil, plugin.ToolError{Message: "Pass the version dream_policy returned"}
		}
		return plugin.Invoke(ctx, s.setPolicy, a, http.MethodPut, "/", nil, args)
	}
}
