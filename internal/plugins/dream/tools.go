package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// The tools run Dream's own routes, so a chat and the app share every check.
func (s *service) tools() map[string]plugin.Tool {
	reasonTeach := ""
	localTasteField := ""
	projectSwitches := "and favoured switch"
	if s.Enabled("taste") {
		reasonTeach = "taste and skip teach taste; "
		localTasteField = `"localTaste":{"type":"boolean","description":"Keep the project's verdicts out of the user's taste."},` + "\n"
		projectSwitches = "favoured and taste switches"
	}
	card := `"card":{"type":"integer","description":"The card to judge, undo or annotate."}`
	// judge is judge_dream's arguments; an administrator's copy adds account.
	judge := `
"action":{"enum":["keep","like","dislike","tie","neither","winner","rate","more","undo","notes","pause","resume","accept","dismiss","clear_inbox","settings","suggest","allocation","reset_limit","withdraw_failed","keep_discard"],"description":"Judge a card, keep it and steer Dream's next ideas toward it (more), undo a verdict or an Inbox decision, write notes, pause or resume Dream, decide an Inbox suggestion, clear the Inbox or ask for suggestions now, change the user's Dream settings or daily allocation, start today's count of a kind afresh, take failed cards out of the deck, or keep a discarded result after all."},
` + card + `,
"reason":{"type":"string","description":"dislike or neither: taste, similar, glitch or skip. ` + reasonTeach + `similar steers the next ideas away for two weeks; glitch only discards. dismiss or clear_inbox: why, in a few words."},
"draft":{"type":"object","description":"accept: the suggestion's project fields, edited."},
"settings":{"type":"object","description":"settings: the fields of status's settings to change; others keep their value."},
"media":{"type":"integer","description":"more: the kept member of a pair or set to steer toward; keep_discard: the discarded result."},
"winner":{"type":"integer","description":"winner: the preferred media ID of a pair."},
"ratings":{"type":"object","additionalProperties":{"type":"number","minimum":-1,"maximum":1},"description":"rate: media ID to a score from -1 to 1, for a set."},
"notes":{"type":"string","description":"notes: the card's notes."},
"proposal":{"type":"integer","description":"accept, dismiss or undo: the Inbox suggestion."},
"allocation":{"type":"object","additionalProperties":false,"description":"allocation: daily limits from 0 to 10,000; null for the default.","properties":{"imageLimit":{"type":["integer","null"]},"videoLimit":{"type":["integer","null"]}}},
"kind":{"enum":["image","video"],"description":"reset_limit: the kind."}`
	project := `"id":{"type":"integer","description":"The project."}`
	aspects, _ := json.Marshal(projectAspects)
	fields := `"version":{"type":"integer","minimum":1,"description":"update: the version you read."},
"name":{"type":"string","description":"The project's name."},
"brief":{"type":"object","additionalProperties":false,"description":"What the project makes.","properties":{
"description":{"type":"string","description":"The idea, in the user's words."},
"styles":{"type":"string","description":"Looks to favour."},
"avoid":{"type":"string","description":"What to keep out."},
"loras":{"type":"array","items":{"type":"string"},"description":"Preferred LoRAs, best first."}},"required":["description"]},
"constraints":{"type":"object","additionalProperties":false,"description":"Limits the project's cards keep to; an empty list allows any.","properties":{
"models":{"type":"array","items":{"type":"string"},"description":"Allowed model IDs."},
"aspects":{"type":"array","items":{"enum":` + string(aspects) + `},"description":"Allowed shapes."},
"resolutions":{"type":"object","additionalProperties":false,"description":"Allowed sizes as WIDTHxHEIGHT for each kind.","properties":{
"image":{"type":"array","items":{"type":"string"},"description":"Allowed image sizes."},
"video":{"type":"array","items":{"type":"string"},"description":"Allowed video sizes."}}},
"loras":{"type":"array","items":{"type":"string"},"description":"Allowed LoRAs."},
"noLoras":{"type":"boolean","description":"Run without LoRAs."},
"transparent":{"type":"boolean","description":"Images with or without a transparent background."},
"ranges":{"type":"object","description":"Bounds for steps, cfg, seconds and count.","propertyNames":{"enum":["steps","cfg","seconds","count"]},
"additionalProperties":{"type":"object","additionalProperties":false,"properties":{"min":{"type":"number","description":"Lowest value."},"max":{"type":"number","description":"Highest value."}}}}}},
"animationTheme":{"type":"string","description":"An Animate theme ID for the project's videos."},
` + localTasteField + `"favoured":{"type":"boolean","description":"Give the project twice its share of Dream's project turns."},
"tryOff":{"type":"boolean","description":"Turn off Add & Try by Itself, so what is added to the project is neither installed nor tried by itself."},
"enabled":{"type":"boolean","description":"Whether Dream works on the project."}`
	sites, siteLabels, outsideSites := []string{"gallery"}, []string{}, []string{}
	if s.Enabled("civitai") {
		sites = append(sites, "civitai")
		siteLabels = append(siteLabels, "Civitai")
		outsideSites = append(outsideSites, "Civitai")
	}
	if s.Enabled("reddit") {
		sites = append(sites, "reddit")
		siteLabels = append(siteLabels, "Reddit")
		outsideSites = append(outsideSites, "Reddit")
	}
	siteLabels = append(siteLabels, "the gallery")
	fromPlaces := siteLabels[0]
	if len(siteLabels) > 1 {
		fromPlaces = strings.Join(siteLabels[:len(siteLabels)-1], ", ") + " or " + siteLabels[len(siteLabels)-1]
	}
	sourceAbout := "add_source: what was added. Give a gallery item's media, or install a LoRA or model first and give its ID."
	if len(outsideSites) > 0 {
		sourceAbout = "add_source: what was added. Import a " + strings.Join(outsideSites, " or ") + " picture, video or post first and give its media; install a LoRA or model first and give its ID."
	}
	siteEnum, _ := json.Marshal(sites)
	sources := []string{"ideas", "likes"}
	sourceDesc := "cards: only those from new ideas, from liked results or projects."
	if s.Enabled("compare") {
		sources = append(sources, "comparisons")
		sourceDesc = "cards: only those from new ideas, from liked results, comparisons or projects."
	}
	sources = append(sources, "projects")
	sourcesEnum, _ := json.Marshal(sources)
	return map[string]plugin.Tool{
		"dream": {Title: "Dream", Call: s.dreamTool("status", "cards", "inbox", "discards"), InputSchema: plugin.Schema(`
"action":{"enum":["status","cards","inbox","discards"],"description":"Read Dream's state, the deck's cards, the Inbox or the discarded results (with the reason where Dream set one aside itself)."},
"kind":{"enum":["image","video"],"description":"cards or discards: only this kind; cards defaults to both, discards to image."},
"source":{"enum":`+string(sourcesEnum)+`,"description":"`+sourceDesc+`"},
"model":{"type":"string","description":"cards: only those made with this model ID."},
"project":{"type":"integer","description":"cards: only this project's."},
"sort":{"enum":["mixed","newest","oldest"],"description":"cards: mixed (default; old and new from the whole deck, no two alike in a row), newest or oldest first."},
"cursor":{"type":"string","description":"discards: the nextCursor of the previous page."}`, `"action"`),
			Description: "Read the user's Dream state, the cards in their deck, their Inbox suggestions and their discards."},
		"judge_dream": {Title: "Judge Dream", Mutates: true, Call: s.dreamTool("keep", "like", "dislike", "tie", "neither", "winner", "rate", "more", "undo", "notes", "pause", "resume", "accept", "dismiss", "clear_inbox", "settings", "suggest", "allocation", "reset_limit", "withdraw_failed", "keep_discard"),
			InputSchema: plugin.Schema(judge, `"action"`), AdminSchema: plugin.Schema(judge+`,
"account":{"type":"integer","description":"pause and resume: an administrator's hold on another account's Dream, by its ID from accounts."}`, `"action"`),
			Description: "Keep, like or dislike a Dream card with a reason, pick a pair's winner or rate a set, undo, write notes, pause or resume Dream, accept, dismiss, clear or ask for Inbox suggestions, change the user's Dream settings and allocation, and recover failed or discarded results."},
		"delete_discards": {Title: "Delete Dream Discards", Mutates: true, Destructive: true, MCPOnly: true, Call: s.dreamTool("delete_discards"),
			InputSchema: plugin.Schema("", ""), Description: "Delete every result the user passed on in Dream, and its files, for good. Only when the user asks."},
		"dream_variations": {Title: "Dream Variations", Mutates: true, Call: s.dreamTool("variations"), InputSchema: plugin.Schema(card+`,
"media":{"type":"integer","description":"The kept member of a pair or set to vary."},
"count":{"type":"integer","minimum":1,"maximum":8,"description":"How many new seeds to queue."}`, `"card","count"`),
			Description: "Keep a Dream card's result and queue new seeds of it, which join the user's gallery as they finish."},
		"project": {Title: "Dream Project", Call: s.projectTool("list", "get", "results", "sources"), InputSchema: plugin.Schema(`
"action":{"enum":["list","get","results","sources"],"description":"List projects, read one, read its results, or read what was added to it from `+fromPlaces+`."},
`+project+`,
"archived":{"type":"boolean","description":"list: archived projects instead."},
"cursor":{"type":"string","description":"results: the nextCursor of the previous page."}`, `"action"`),
			Description: "List the user's Dream projects, read one with its brief and limits, read its results, or read its sources."},
		"edit_project": {Title: "Edit Dream Project", Mutates: true, Call: s.projectTool("create", "update", "undo", "add_source", "remove_source"), InputSchema: plugin.Schema(`
"action":{"enum":["create","update","undo","add_source","remove_source"],"description":"Create a project, update one at the version you read, undo its last change, or add or remove a source."},
`+project+`,
`+fields+`,
"source":{"type":"object","additionalProperties":false,"description":"`+sourceAbout+`","properties":{
"kind":{"enum":["image","video","post","lora","model"],"description":"What it is."},
"site":{"enum":`+string(siteEnum)+`,"description":"Where it came from."},
"title":{"type":"string","description":"Its title on its site."},
"link":{"type":"string","description":"Its HTTPS page on its site."},
"media":{"type":"array","items":{"type":"integer"},"description":"image, video or post: the gallery items imported for it."},
"name":{"type":"string","description":"lora or model: its ID here; leave out for one not installed."},
"picture":{"type":"string","description":"lora or model: an HTTPS link to its picture on its site."}},"required":["kind","site"]},
"sourceId":{"type":"integer","description":"remove_source: the source, from sources."}`, `"action"`),
			Description: "Create or edit a Dream project: its brief, limits, Animate template, " + projectSwitches + "; undo its last change; or add a picture, post, LoRA or model to it as a source, or remove one (what it brought stays). Creating answers with close, the project already most like it, to offer opening or adding to that one instead."},
		"delete_project": {Title: "Delete Dream Project", Mutates: true, Call: s.projectTool("delete"),
			InputSchema: plugin.Schema(project, `"id"`), Description: "Delete a Dream project; its results stay in the gallery, and edit_project undo brings it back. Only when the user asks."},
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
		Source   string            `json:"source"`
		Model    string            `json:"model"`
		Project  int64             `json:"project"`
		Sort     string            `json:"sort"`
		Cursor   string            `json:"cursor"`
		Card     int64             `json:"card"`
		Winner   int64             `json:"winner"`
		Ratings  map[int64]float64 `json:"ratings"`
		Notes    string            `json:"notes"`
		Proposal int64             `json:"proposal"`
		Media    int64             `json:"media"`
		Count    int               `json:"count"`
		Reason   string            `json:"reason"`
		Settings json.RawMessage   `json:"settings"`
		Draft    json.RawMessage   `json:"draft"`
		Alloc    json.RawMessage   `json:"allocation"`
		Account  int64             `json:"account"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(actions) == 1 {
		args.Action = actions[0]
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.Choose(actions)
	}
	card, proposal := map[string]string{"id": strconv.FormatInt(args.Card, 10)}, map[string]string{"id": strconv.FormatInt(args.Proposal, 10)}
	call := func(handler func(http.ResponseWriter, *http.Request, store.Account), method, path string, values map[string]string, body any) (any, error) {
		return plugin.Invoke(ctx, s.access(handler), a, method, path, values, body)
	}
	switch args.Action {
	case "status":
		return call(s.state, http.MethodGet, "/", nil, nil)
	case "cards":
		query := url.Values{"kind": {args.Kind}, "source": {args.Source}, "model": {args.Model}, "sort": {args.Sort}}
		if args.Project != 0 {
			query.Set("project", strconv.FormatInt(args.Project, 10))
		}
		return call(s.cards, http.MethodGet, "/?"+query.Encode(), nil, nil)
	case "keep", "like", "dislike", "tie", "neither", "winner", "rate":
		return call(s.verdict, http.MethodPut, "/", card, feedback{Action: args.Action, WinnerID: args.Winner, Ratings: args.Ratings, Reason: args.Reason})
	case "more":
		return call(s.more, http.MethodPost, "/", card, map[string]int64{"mediaId": args.Media})
	case "variations":
		return call(s.variations, http.MethodPost, "/", card, map[string]int64{"mediaId": args.Media, "count": int64(args.Count)})
	case "discards":
		return call(s.past, http.MethodGet, "/?choice=discarded&kind="+cmp.Or(args.Kind, "image")+"&cursor="+url.QueryEscape(args.Cursor), nil, nil)
	case "undo":
		if args.Proposal != 0 {
			return call(s.undoProposal, http.MethodDelete, "/", proposal, nil)
		}
		return call(s.undo, http.MethodDelete, "/", card, nil)
	case "notes":
		return call(s.notes, http.MethodPut, "/", card, map[string]string{"text": args.Notes})
	case "pause", "resume":
		if args.Account != 0 && args.Account != a.ID {
			return plugin.Invoke(ctx, s.ownerState, a, http.MethodPost, "/"+args.Action, map[string]string{"id": strconv.FormatInt(args.Account, 10)}, nil)
		}
		return call(s.pause, http.MethodPost, "/"+args.Action, nil, nil)
	case "inbox":
		return call(s.inbox, http.MethodGet, "/", nil, nil)
	case "clear_inbox":
		return call(s.clearInbox, http.MethodPost, "/", nil, map[string]string{"reason": args.Reason})
	case "settings":
		return call(s.configure, http.MethodPut, "/", nil, args.Settings)
	case "suggest":
		return call(s.suggest, http.MethodPost, "/", nil, nil)
	case "allocation":
		return call(s.setAllocation, http.MethodPut, "/", nil, args.Alloc)
	case "reset_limit":
		return call(s.resetLimit, http.MethodPost, "/", nil, map[string]string{"kind": args.Kind})
	case "withdraw_failed":
		return call(s.withdrawFailed, http.MethodPost, "/", nil, nil)
	case "keep_discard":
		return call(s.acceptDiscard, http.MethodPost, "/", map[string]string{"id": strconv.FormatInt(args.Media, 10)}, nil)
	case "delete_discards":
		return call(s.deleteDiscards, http.MethodDelete, "/", nil, nil)
	case "accept", "dismiss":
		return call(s.decideProposal, http.MethodPut, "/", proposal, map[string]any{"action": args.Action, "reason": args.Reason, "draft": args.Draft})
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}

func (s *service) projectTool(actions ...string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		return s.projectAction(ctx, a, raw, actions)
	}
}

func (s *service) projectAction(ctx context.Context, a store.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		projectInput
		Action   string      `json:"action"`
		ID       int64       `json:"id"`
		Archived bool        `json:"archived"`
		Cursor   string      `json:"cursor"`
		Source   sourceInput `json:"source"`
		SourceID int64       `json:"sourceId"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(actions) == 1 {
		args.Action = actions[0]
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.Choose(actions)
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
		return call(s.projectResults, http.MethodGet, "/?cursor="+url.QueryEscape(args.Cursor), id, nil)
	case "create", "update":
		if !a.Access.Features["dream"] {
			return nil, store.FeatureError("dream")
		}
		// A chat passes only what changed, so what it leaves out keeps its value.
		before := projectInput{Enabled: true}
		if args.Action == "create" {
			args.ID = 0
		} else if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			existing, err := getProject(ctx, tx, a.ID, args.ID)
			before = existing.input()
			return err
		}); err != nil {
			return nil, err
		}
		args.projectInput = before
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		saved, err := s.storeProject(ctx, a.ID, args.ID, args.projectInput, change{by: "chat"})
		if errors.Is(err, plugin.ErrToolArguments) {
			return nil, plugin.ToolError{Message: "Give a project name, brief, valid limits and, for an update, the version you read"}
		}
		if err == nil && args.ID == 0 {
			if close, err := s.closest(ctx, a.ID, saved.ID, saved.Name, saved.Brief.Description); err == nil && close != nil {
				saved.Close = &closeProject{close.ID, close.Name, close.Archived}
			}
		}
		return saved, err
	case "undo":
		return call(s.undoProject, http.MethodPost, "/", id, nil)
	case "sources":
		return call(s.projectSources, http.MethodGet, "/", id, nil)
	case "add_source":
		return call(s.addSource, http.MethodPost, "/", id, args.Source)
	case "remove_source":
		return call(s.removeSource, http.MethodDelete, "/", map[string]string{"id": id["id"], "source": strconv.FormatInt(args.SourceID, 10)}, nil)
	case "delete":
		return call(s.archiveProject, http.MethodDelete, "/", id, nil)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}
