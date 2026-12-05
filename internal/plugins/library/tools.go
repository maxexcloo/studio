package library

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const recordProperties = `"id":{"type":"string"},
"name":{"type":"string"},
"description":{"type":"string"},
"data":{"type":"object"},
"version":{"type":"integer","minimum":0,"description":"The version you read; 0 creates a record."}`

func (l library) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"library": {Title: "Library", Call: l.lookupTool, InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"kind":{"enum":["models","styles","guides","guide-bindings","instructions","templates","shared-presets","loras","profiles"],"description":"styles hold Animate themes and modifiers (data.kind animate) and change templates (data.kind change)."},
"query":{"type":"string"},
"id":{"type":"string","description":"Read one record with its version history."}},"required":["kind"]}`),
			Description: "Search Studio Library: model definitions, Animate themes, change templates, guides, instructions, shared presets, LoRAs and profiles."},
		"library_edit": {Title: "Edit Library", Admin: true, Mutates: true, Destructive: true, Call: l.editTool, InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["save","delete","revert","proposals","accept","decline"]},
"kind":{"enum":["models","styles","guides","guide-bindings","instructions","templates","shared-presets","loras","profiles"]},
` + recordProperties + `,
"uncensored":{"type":"boolean"},
"from":{"type":"integer","description":"revert: the older version to restore."},
"proposal":{"type":"string","description":"accept or decline: the proposal id."}},"required":["action"]}`),
			Description: "Change Library records for everyone: save or delete a record at the version you read, restore an older version, or list, accept or decline AI-drafted proposals."},
		"presets": {Title: "Presets", Mutates: true, Call: l.collectionTool(presetKind), InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["list","get","save","delete"]},
"query":{"type":"string"},
` + recordProperties + `},"required":["action"]}`),
			Description: "List, read, save or delete the user's generation presets. data holds model and the request settings; a LoRA stack preset has parts [\"loras\"], a family and loras."},
		"people": {Title: "People", Mutates: true, Call: l.peopleTool, InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["list","get","save","delete","describe"]},
"query":{"type":"string"},
` + recordProperties + `,
"references":{"type":"array","items":{"type":"integer"},"maxItems":12,"description":"Gallery image ids; the first is the primary."},
"image":{"type":"integer","description":"describe: a gallery image of the person."}},"required":["action"]}`),
			Description: "Manage saved people the user mentions as @Name: list, read, save with a description and reference images, delete, or describe a person's appearance from an image."},
		"loras": {Title: "LoRAs", Mutates: true, Call: l.lorasTool, InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"action":{"enum":["list","info","ratings","rate"]},
"model":{"type":"string","description":"list and info: the generation model."},
"name":{"type":"string"},
"rating":{"enum":["like","dislike","none"]}},"required":["action"]}`),
			Description: "List the LoRAs a model can use, read one, or read and set the user's likes and dislikes."},
	}
}

type recordArgs struct {
	Action      string          `json:"action"`
	Kind        string          `json:"kind"`
	Query       string          `json:"query"`
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Data        json.RawMessage `json:"data"`
	Version     int64           `json:"version"`
	Uncensored  bool            `json:"uncensored"`
	From        int64           `json:"from"`
	Proposal    string          `json:"proposal"`
	References  []int64         `json:"references"`
	Image       int64           `json:"image"`
}

func (l library) lookupTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args recordArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(args.Query) > 512 {
		return nil, plugin.ToolError{Message: "Keep the query under 512 bytes"}
	}
	owner, ok := scope(args.Kind, a)
	if !ok {
		return nil, store.ErrForbidden
	}
	if args.ID == "" {
		return entries(ctx, l.Store, owner, args.Kind, args.Query, "", a, 20)
	}
	values := map[string]string{"kind": args.Kind, "id": args.ID}
	record, err := plugin.Invoke(ctx, l.item, a, http.MethodGet, "/", values, nil)
	if err != nil {
		return nil, err
	}
	history, err := plugin.Invoke(ctx, l.versions, a, http.MethodGet, "/", values, nil)
	return map[string]any{"record": record, "history": history}, err
}

// record saves or deletes one Library record through its route, so tools share its checks.
func (l library) record(ctx context.Context, a store.Account, kind string, args recordArgs) (any, error) {
	values := map[string]string{"kind": kind, "id": args.ID}
	if args.ID == "" {
		return nil, plugin.ToolError{Message: "Name the record's id"}
	}
	switch args.Action {
	case "get":
		return plugin.Invoke(ctx, l.item, a, http.MethodGet, "/", values, nil)
	case "save":
		return plugin.Invoke(ctx, l.item, a, http.MethodPut, "/", values, Entry{Name: args.Name, Description: args.Description,
			Data: args.Data, Uncensored: args.Uncensored, Version: args.Version})
	case "delete":
		return plugin.Invoke(ctx, l.item, a, http.MethodDelete, fmt.Sprintf("/?version=%d", args.Version), values, nil)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action}
}

func (l library) editTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args recordArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "proposals":
		return plugin.Invoke(ctx, l.proposals, a, http.MethodGet, "/?status=pending", nil, nil)
	case "accept", "decline":
		return plugin.Invoke(ctx, l.decide, a, http.MethodPost, "/", map[string]string{"id": args.Proposal},
			map[string]any{"Decision": args.Action, "Version": args.Version})
	case "revert":
		return plugin.Invoke(ctx, l.revert, a, http.MethodPost, "/", map[string]string{"kind": args.Kind, "id": args.ID},
			map[string]int64{"version": args.Version, "from": args.From})
	}
	return l.record(ctx, a, args.Kind, args)
}

func (l library) collectionTool(kind string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		var args recordArgs
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		if args.Action == "list" {
			return plugin.Invoke(ctx, l.list, a, http.MethodGet, "/?q="+url.QueryEscape(args.Query), map[string]string{"kind": kind}, nil)
		}
		return l.record(ctx, a, kind, args)
	}
}

func (l library) peopleTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args recordArgs
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !a.Access.Features["characters"] {
		return nil, store.ErrForbidden
	}
	switch args.Action {
	case "list":
		return plugin.Invoke(ctx, l.list, a, http.MethodGet, "/?q="+url.QueryEscape(args.Query), map[string]string{"kind": peopleKind}, nil)
	case "describe":
		return l.describePerson(ctx, a, args.Image)
	case "save":
		data := map[string]any{"referenceIds": args.References}
		if len(args.References) == 0 {
			data["referenceIds"] = []int64{}
		}
		args.Data, _ = json.Marshal(data)
	}
	return l.record(ctx, a, peopleKind, args)
}

// describePerson writes a saved person's lasting appearance from a gallery image.
func (l library) describePerson(ctx context.Context, a store.Account, id int64) (any, error) {
	if l.visionModel == "" || l.Media == nil {
		return nil, plugin.ToolError{Message: "Describing people needs Library's vision model"}
	}
	if !a.Access.Features["promptAssistant"] {
		return nil, store.ErrForbidden
	}
	item, err := l.Store.Media(ctx, a.ID, id)
	if err != nil {
		return nil, err
	}
	if item.DeletedAt != nil || item.Kind != "image" {
		return nil, plugin.ToolError{Message: "Choose an available image"}
	}
	image, err := l.Media.ThumbnailURL(item, 1<<20)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	text, err := l.Radiance.Vision(ctx, l.visionModel, "Describe the main person's lasting appearance in one short phrase for an image prompt: apparent age range, build, skin tone, face, and hair color and style. Leave out clothing, pose, expression and setting. Use American English. Reply with only the phrase.", []string{image})
	if err != nil {
		return nil, err
	}
	return map[string]string{"description": strings.Trim(strings.TrimSpace(text), `".`)}, nil
}

func (l library) lorasTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string `json:"action"`
		Model  string `json:"model"`
		Name   string `json:"name"`
		Rating string `json:"rating"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !a.Access.Features["loras"] {
		return nil, store.ErrForbidden
	}
	switch args.Action {
	case "list":
		return plugin.Invoke(ctx, l.loras, a, http.MethodGet, "/?model="+url.QueryEscape(args.Model), nil, nil)
	case "info":
		return plugin.Invoke(ctx, l.adapterInfo, a, http.MethodGet, "/?model="+url.QueryEscape(args.Model)+"&id="+url.QueryEscape(args.Name), nil, nil)
	case "rate":
		rating := &args.Rating
		if args.Rating == "none" {
			rating = nil
		}
		if err := RateLoRAs(ctx, l.Store, a.ID, []loraRating{{args.Name, rating}}); err != nil {
			return nil, plugin.ToolError{Message: "Name a LoRA and rate it like, dislike or none"}
		}
		l.Publish(a.ID, "lora.rated", []loraRating{{args.Name, rating}})
		fallthrough
	case "ratings":
		return LoRARatings(ctx, l.Store, a.ID)
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action}
}
