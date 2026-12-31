package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/proposals"
	"github.com/maxexcloo/studio/internal/plugins/dream/review"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// The actions of Dream's tools.
var readActions = []string{"status", "cards", "morning_picks", "inbox", "discards", "estimate", "source_rates"}
var judgeActions = []string{"keep", "like", "dislike", "tie", "neither", "winner", "rate", "more", "undo", "pause", "resume", "accept", "dismiss", "clear_inbox", "settings", "suggest", "allocation", "reset_limit", "withdraw_failed", "keep_discard"}
var projectReads = []string{"list", "get", "results", "sources"}
var projectEdits = []string{"create", "update", "undo", "add_source", "remove_source"}

// The tools make the calls Dream's routes serve, so a chat and the app share every check.
func (s *service) tools() map[string]plugin.Tool {
	reasonTeach := ""
	localTasteField := ""
	projectSwitches := "and favoured switch"
	if s.Enabled("taste") {
		reasonTeach = "taste and skip teach taste; "
		localTasteField = `"localTaste":{"type":"boolean","description":"Keep the project's verdicts out of the user's taste."},` + "\n"
		projectSwitches = "favoured and taste switches"
	}
	card := `"card":{"type":"integer","description":"The card to judge or undo. Keep or like a character card to save who it holds to Characters; either teaches the user's taste."}`
	// judge is judge_dream's arguments; an administrator's copy adds account.
	judge := `
"action":{` + plugin.Enum(judgeActions...) + `,"description":"Judge a card, keep it and steer Dream toward it (more), undo a verdict or a decision on a suggestion, pause or resume Dream, decide a suggestion, clear them all (clear_inbox) or ask for some now, change the user's Dream settings or daily allocation, start today's count of a kind afresh, take failed cards out of the deck, or keep a discarded result after all."},
` + card + `,
"reason":{"type":"string","description":"dislike or neither: taste, similar, glitch or skip. ` + reasonTeach + `similar steers Dream away from it for two weeks; glitch only discards. dismiss or clear_inbox: why, in a few words."},
"draft":{"type":"object","description":"accept: the suggestion's project fields, edited."},
"settings":{"type":"object","description":"settings: the fields of status's settings to change; others keep their value. pauseAfterUnseenImages and pauseAfterUnseenVideos: how many unseen cards Dream stops at; 0, for administrators, never stops."},
"media":{"type":"integer","description":"more: the kept member of a pair or set to steer toward; keep_discard: the discarded result."},
"winner":{"type":"integer","description":"winner: the preferred media ID of a pair."},
"ratings":{"type":"object","additionalProperties":{"type":"number","minimum":-1,"maximum":1},"description":"rate: media ID to a score from -1 to 1, for a set."},
"proposal":{"type":"integer","description":"accept, dismiss or undo: the suggestion."},
"allocation":{"type":"object","additionalProperties":false,"description":"allocation: daily limits from 0, which makes none of that kind, to 10,000; null for the default.","properties":{"imageLimit":{"type":["integer","null"]},"videoLimit":{"type":["integer","null"]}}},
"kind":{"enum":["image","video"],"description":"reset_limit: the kind."}`
	project := `"id":{"type":"integer","description":"The project."}`
	fields := `"version":{"type":"integer","minimum":1,"description":"update: the version you read."},
"name":{"type":"string","description":"The project's name."},
"brief":{"type":"object","additionalProperties":false,"description":"What the project makes.","properties":{
"description":{"type":"string","description":"The idea, in the user's words."},
"styles":{"type":"string","description":"Looks to favour."},
"avoid":{"type":"string","description":"What to keep out."},
"loras":{"type":"array","items":{"type":"string"},"description":"Preferred LoRAs, best first."}},"required":["description"]},
"constraints":{"type":"object","additionalProperties":false,"description":"Limits the project's cards keep to; an empty list allows any.","properties":{
"recipes":{"type":"array","items":{"type":"string"},"description":"Saved recipes the project's ideas run on, by name from recipes."},
"models":{"type":"array","items":{"type":"string"},"description":"Allowed model IDs."},
"aspects":{"type":"array","items":{` + plugin.Enum(taste.Orientations...) + `},"description":"Allowed shapes."},
"resolutions":{"type":"object","additionalProperties":false,"description":"Allowed sizes as WIDTHxHEIGHT for each kind.","properties":{
"image":{"type":"array","items":{"type":"string"},"description":"Allowed image sizes."},
"video":{"type":"array","items":{"type":"string"},"description":"Allowed video sizes."}}},
"loras":{"type":"array","items":{"type":"string"},"description":"Allowed LoRAs."},
"noLoras":{"type":"boolean","description":"Run without LoRAs."},
"transparent":{"type":"boolean","description":"Images with or without a transparent background."},
"ranges":{"type":"object","description":"Bounds for steps, cfg, seconds and count.","propertyNames":{` + plugin.Enum(slices.Sorted(maps.Keys(wire.RangeParams))...) + `},
"additionalProperties":{"type":"object","additionalProperties":false,"properties":{"min":{"type":"number","description":"Lowest value."},"max":{"type":"number","description":"Highest value."}}}}}},
"animationTheme":{"type":"string","description":"An Animate theme ID for the project's videos."},
"cast":{"type":"object","additionalProperties":false,"description":"Who the project's people are; leave out for anyone.","properties":{
"characters":{"type":"array","items":{"type":"integer"},"description":"Saved characters to keep, by ID from characters."}}},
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
	sources := []string{"ideas", "likes"}
	sourceDesc := "cards: only those from new ideas, from liked results, projects, characters or what they saved elsewhere."
	if s.Enabled("compare") {
		sources = append(sources, "comparisons")
		sourceDesc = "cards: only those from new ideas, from liked results, comparisons, projects, characters or what they saved elsewhere."
	}
	sources = append(sources, "projects", "characters")
	if len(outsideSites) > 0 {
		sources = append(sources, "saves")
	}
	return map[string]plugin.Tool{
		"dream": {Title: "Dream", Call: s.dreamTool(readActions...), InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(readActions...)+`,"description":"Read Dream's state, the deck's cards, Morning Picks (the best new cards since the last ones, what Dream learnt and models that earned no likes), the suggestions waiting (inbox) or the discarded results (with the reason where Dream set one aside itself), or, for administrators, about how many items fit in Dream's daily hours, or how each source of its cards is received (source_rates: liked, accepted, disliked and set aside, with explore, taste and the rest apart)."},
"since":{"type":"string","description":"source_rates: the first day or time of the cards' making; 30 days before until when left out."},
"until":{"type":"string","description":"source_rates: the day or time to stop before; now when left out."},
"window":{"type":"string","description":"estimate: hours to try, such as 22:00-06:00; Dream's own when left out."},
"kind":{"enum":["image","video"],"description":"cards or discards: only this kind; cards defaults to both, discards to image."},
"source":{`+plugin.Enum(sources...)+`,"description":"`+sourceDesc+`"},
"model":{"type":"string","description":"cards: only those made with this model ID."},
"project":{"type":"integer","description":"cards: only this project's."},
"sort":{`+plugin.Enum(deck.CardSorts...)+`,"description":"cards: mixed (default; old and new from the whole deck, no two alike in a row), newest or oldest first."},
"cursor":{"type":"string","description":"discards: the nextCursor of the previous page."}`, `"action"`),
			Description: "Read the user's Dream state, the cards in their deck, their Morning Picks, its suggestions and their discards."},
		"judge_dream": {Title: "Judge Dream", Mutates: true, Call: s.dreamTool(judgeActions...),
			InputSchema: plugin.Schema(judge, `"action"`), AdminSchema: plugin.Schema(judge+`,
"account":{"type":"integer","description":"pause and resume: an administrator's pause of another account's Dream, by its ID from accounts."}`, `"action"`),
			Description: "Keep, like or dislike a Dream card with a reason, pick a pair's winner or rate a set, undo, pause or resume Dream, accept, dismiss, clear or ask for suggestions, change the user's Dream settings and allocation, and recover failed or discarded results."},
		"delete_discards": {Title: "Delete Dream Discards", Mutates: true, Destructive: true, MCPOnly: true, Call: s.dreamTool("delete_discards"),
			InputSchema: plugin.Schema(`"includeUnreviewed":{"type":"boolean","description":"Also delete results Dream set aside that have not been reviewed yet."}`, ""),
			Description: "Delete reviewed results passed on in Dream, and their files, for good. Unreviewed results Dream set aside stay unless includeUnreviewed is true. Only when the user asks."},
		"dream_variations": {Title: "Dream Variations", Mutates: true, Call: s.dreamTool("variations"), InputSchema: plugin.Schema(card+`,
"media":{"type":"integer","description":"The kept member of a pair or set to vary."},
"count":{"type":"integer","minimum":1,"maximum":8,"description":"How many new seeds to queue."}`, `"card","count"`),
			Description: "Keep a Dream card's result and queue new seeds of it, which join the user's gallery as they finish."},
		"project": {Title: "Dream Project", Call: s.projectTool(projectReads...), InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(projectReads...)+`,"description":"List projects, read one, read its results, or read what was added to it from `+fromPlaces+`."},
`+project+`,
"archived":{"type":"boolean","description":"list: archived projects instead."},
"cursor":{"type":"string","description":"results: the nextCursor of the previous page."}`, `"action"`),
			Description: "List the user's Dream projects, read one with its brief and limits, read its results, or read its sources."},
		"edit_project": {Title: "Edit Dream Project", Mutates: true, Call: s.projectTool(projectEdits...), InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(projectEdits...)+`,"description":"Create a project, update one at the version you read, undo its last change, or add or remove a source."},
`+project+`,
`+fields+`,
"source":{"type":"object","additionalProperties":false,"description":"`+sourceAbout+`","properties":{
"kind":{"enum":["image","video","post","lora","model"],"description":"What it is."},
"site":{`+plugin.Enum(sites...)+`,"description":"Where it came from."},
"title":{"type":"string","description":"Its title on its site."},
"link":{"type":"string","description":"Its HTTPS page on its site."},
"media":{"type":"array","items":{"type":"integer"},"description":"image, video or post: the gallery items imported for it."},
"name":{"type":"string","description":"lora or model: its ID here; leave out for one not installed."},
"picture":{"type":"string","description":"lora or model: an HTTPS link to its picture on its site."}},"required":["kind","site"]},
"sourceId":{"type":"integer","description":"remove_source: the source, from sources."}`, `"action"`),
			Description: "Create or edit a Dream project: its brief, limits, cast, Animate template, " + projectSwitches + "; undo its last change; or add a picture, post, LoRA or model to it as a source, or remove one (what it brought stays). Creating answers with close, the project already most like it, to offer opening or adding to that one instead."},
		"delete_project": {Title: "Delete Dream Project", Mutates: true, Call: s.projectTool("delete"),
			InputSchema: plugin.Schema(project, `"id"`), Description: "Delete a Dream project; its results stay in the gallery, and edit_project undo brings it back. Only when the user asks."},
	}
}

func (s *service) dreamTool(actions ...string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
		return s.dreamAction(ctx, a, raw, actions)
	}
}

func (s *service) dreamAction(ctx context.Context, a accounts.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		Action            string                     `json:"action"`
		Kind              string                     `json:"kind"`
		Source            string                     `json:"source"`
		Model             string                     `json:"model"`
		Project           int64                      `json:"project"`
		Sort              string                     `json:"sort"`
		Cursor            string                     `json:"cursor"`
		Window            string                     `json:"window"`
		Since             string                     `json:"since"`
		Until             string                     `json:"until"`
		Card              int64                      `json:"card"`
		Winner            int64                      `json:"winner"`
		Ratings           map[int64]float64          `json:"ratings"`
		Proposal          int64                      `json:"proposal"`
		Media             int64                      `json:"media"`
		Count             int                        `json:"count"`
		Reason            string                     `json:"reason"`
		IncludeUnreviewed bool                       `json:"includeUnreviewed"`
		Settings          map[string]json.RawMessage `json:"settings"`
		Draft             *wire.ProjectInput         `json:"draft"`
		Alloc             wire.Allocation            `json:"allocation"`
		Account           int64                      `json:"account"`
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
	card, proposal := wire.Named{ID: args.Card}, wire.Named{ID: args.Proposal}
	switch args.Action {
	case "status":
		return guard(s.deck.State)(ctx, a, plugin.None{})
	case "estimate":
		return s.deck.Estimate(ctx, a, deck.EstimateQuery{Window: args.Window})
	case "cards":
		query := deck.CardQuery{Kind: args.Kind, Source: args.Source, Model: args.Model, Sort: args.Sort}
		if args.Project != 0 {
			query.Project = strconv.FormatInt(args.Project, 10)
		}
		return guard(s.deck.Cards)(ctx, a, query)
	case "source_rates":
		return guard(s.deck.SourceRates)(ctx, a, deck.SourceRatesQuery{Since: args.Since, Until: args.Until})
	case "morning_picks":
		return guard(s.deck.Morning)(ctx, a, plugin.None{})
	case "keep", "like", "dislike", "tie", "neither", "winner", "rate":
		return guard(s.review.Verdict)(ctx, a, wire.Feedback{Named: card, Action: args.Action, WinnerID: args.Winner, Ratings: args.Ratings, Reason: args.Reason})
	case "more":
		return guard(s.review.More)(ctx, a, wire.MemberForm{Named: card, MediaID: args.Media})
	case "variations":
		return guard(s.review.Variations)(ctx, a, wire.VariationsForm{MemberForm: wire.MemberForm{Named: card, MediaID: args.Media}, Count: args.Count})
	case "discards":
		return guard(s.deck.Past)(ctx, a, deck.PastQuery{Kind: cmp.Or(args.Kind, "image"), Cursor: args.Cursor})
	case "undo":
		if args.Proposal != 0 {
			return guard(s.proposals.UndoProposal)(ctx, a, proposal)
		}
		return guard(s.review.Undo)(ctx, a, card)
	case "pause", "resume":
		if args.Account != 0 && args.Account != a.ID {
			return s.SetOwnerPaused(ctx, a, core.AccountNamed{ID: args.Account}, args.Action == "pause")
		}
		if args.Action == "pause" {
			return guard(s.Pause)(ctx, a, plugin.None{})
		}
		return guard(s.Resume)(ctx, a, plugin.None{})
	case "inbox":
		return guard(s.proposals.Inbox)(ctx, a, proposals.InboxQuery{})
	case "clear_inbox":
		return guard(s.proposals.ClearInbox)(ctx, a, wire.InboxReason{Reason: args.Reason})
	case "settings":
		return guard(s.Configure)(ctx, a, args.Settings)
	case "suggest":
		return guard(s.proposals.Suggest)(ctx, a, plugin.None{})
	case "allocation":
		return guard(s.SetAllocation)(ctx, a, args.Alloc)
	case "reset_limit":
		return guard(s.ResetLimit)(ctx, a, wire.KindForm{Kind: args.Kind})
	case "withdraw_failed":
		return guard(s.deck.WithdrawFailed)(ctx, a, plugin.None{})
	case "keep_discard":
		return guard(s.review.AcceptDiscard)(ctx, a, wire.Named{ID: args.Media})
	case "delete_discards":
		var q review.DeleteDiscardsQuery
		if args.IncludeUnreviewed {
			q.All = "true"
		}
		return guard(s.review.DeleteDiscards)(ctx, a, q)
	case "accept", "dismiss":
		return guard(s.proposals.DecideProposal)(ctx, a, wire.ProposalForm{Named: proposal, Action: args.Action, Reason: args.Reason, Draft: args.Draft})
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}

func (s *service) projectTool(actions ...string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
		return s.projectAction(ctx, a, raw, actions)
	}
}

func (s *service) projectAction(ctx context.Context, a accounts.Account, raw json.RawMessage, actions []string) (any, error) {
	var args struct {
		wire.ProjectInput
		Action   string           `json:"action"`
		ID       int64            `json:"id"`
		Archived bool             `json:"archived"`
		Cursor   string           `json:"cursor"`
		Source   wire.SourceInput `json:"source"`
		SourceID int64            `json:"sourceId"`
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
	id, sources := wire.Named{ID: args.ID}, wire.ProjectNamed{ID: args.ID}
	switch args.Action {
	case "list":
		return guard(s.projects.Projects)(ctx, a, projects.ProjectsQuery{Archived: strconv.FormatBool(args.Archived)})
	case "get":
		return guard(s.projects.Project)(ctx, a, id)
	case "results":
		return guard(s.deck.ProjectResults)(ctx, a, deck.ResultsQuery{Named: id, CardQuery: deck.CardQuery{Cursor: args.Cursor}})
	case "create", "update":
		if !a.Access.Features["dream"] {
			return nil, accounts.FeatureError("dream")
		}
		// A chat passes only what changed, so what it leaves out keeps its value.
		before := wire.ProjectInput{Enabled: true}
		if args.Action == "create" {
			args.ID = 0
		} else if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			existing, err := projects.GetProject(ctx, tx, a.ID, args.ID)
			before = existing.Input()
			return err
		}); err != nil {
			return nil, err
		}
		args.ProjectInput = before
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		saved, err := s.projects.StoreProject(ctx, a.ID, args.ID, args.ProjectInput, projects.Change{By: "chat"})
		if errors.Is(err, plugin.ErrToolArguments) {
			return nil, plugin.ToolError{Message: "Give a project name, brief, valid limits and, for an update, the version you read"}
		}
		if err == nil && args.ID == 0 {
			if close, err := s.projects.Closest(ctx, a.ID, saved.ID, saved.Name, saved.Brief.Description); err == nil && close != nil {
				saved.Close = &wire.CloseProject{ID: close.ID, Name: close.Name, Archived: close.Archived}
			}
		}
		return saved, err
	case "undo":
		return guard(s.projects.UndoProject)(ctx, a, id)
	case "sources":
		return guard(s.projects.ProjectSources)(ctx, a, sources)
	case "add_source":
		args.Source.ProjectNamed = sources
		return guard(s.projects.AddSource)(ctx, a, args.Source)
	case "remove_source":
		return guard(s.projects.RemoveSource)(ctx, a, projects.SourceNamed{ProjectNamed: sources, SourceID: args.SourceID})
	case "delete":
		return guard(s.projects.ArchiveProject)(ctx, a, id)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}
