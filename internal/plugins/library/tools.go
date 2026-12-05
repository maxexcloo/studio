package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	recordID      = `"id":{"type":"string","description":"The record's ID."}`
	recordVersion = `"version":{"type":"integer","minimum":0,"description":"The version you read; 0 creates a record."}`
	recordFields  = recordID + `,
"name":{"type":"string","description":"Its display name."},
"description":{"type":"string","description":"What it is for."},
"data":{"type":"object","description":"Its settings, as library returns them."},
` + recordVersion
	queryField = `"query":{"type":"string","description":"Words to search for."}`
	userKinds  = `"models","styles","guides","guide-bindings","instructions","templates","shared-presets","loras"`
)

func readAction(actions, about string) string {
	return `"action":{"enum":[` + actions + `],"description":"` + about + `"}`
}

func (l library) tools() map[string]plugin.Tool {
	lookup := func(kinds string) json.RawMessage {
		return plugin.Schema(`"kind":{"enum":[`+kinds+`],"description":"The collection; styles hold Animate themes and modifiers (data.kind animate) and change templates (data.kind change)."},
`+queryField+`,
"id":{"type":"string","description":"Read one record with its version history."}`, `"kind"`)
	}
	return map[string]plugin.Tool{
		"library": {Title: "Library", Call: l.tool(nil, l.lookup), InputSchema: lookup(userKinds), AdminSchema: lookup(userKinds + `,"profiles"`),
			Description: "Search Studio Library or read one record with its history: model definitions, Animate themes, change templates, guides, instructions, shared presets and LoRAs."},
		"library_edit": {Title: "Edit Library", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool(nil, l.edit),
			InputSchema: plugin.Schema(readAction(`"save","delete","revert","proposals","accept","decline"`, "save or delete a record at the version you read, restore an older version, or list, accept or decline AI drafts.")+`,
"kind":{"enum":[`+userKinds+`,"profiles"],"description":"The collection."},
`+recordFields+`,
"uncensored":{"type":"boolean","description":"Only for accounts with Uncensored Models."},
"from":{"type":"integer","description":"revert: the older version to restore."},
"proposal":{"type":"string","description":"accept or decline: the proposal ID."}`, `"action"`),
			Description: "Change Library records for everyone. Only when the user asks, after reading the record."},
		"presets": {Title: "Presets", Call: l.tool([]string{"list", "get"}, l.collection(presetKind)),
			InputSchema: plugin.Schema(readAction(`"list","get"`, "list the presets or read one.")+`,`+queryField+`,`+recordID, `"action"`),
			Description: "List or read the user's generation presets, including LoRA stack presets."},
		"save_preset": {Title: "Save Preset", Mutates: true, Call: l.tool([]string{"save"}, l.collection(presetKind)), InputSchema: plugin.Schema(recordFields, `"id","name","data"`),
			Description: "Save a generation preset: data holds model and the request settings; a LoRA stack preset has parts [\"loras\"], a family and loras."},
		"delete_preset": {Title: "Delete Preset", Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool([]string{"delete"}, l.collection(presetKind)),
			InputSchema: plugin.Schema(recordID+`,`+recordVersion, `"id","version"`), Description: "Delete one of the user's presets. Only when the user asks."},
		"cards": {Title: "People", Call: l.tool([]string{"list", "get", "describe"}, l.people),
			InputSchema: plugin.Schema(readAction(`"list","get","describe"`, "list saved people, read one, or describe a person's appearance from an image.")+`,`+queryField+`,`+recordID+`,
"image":{"type":"integer","description":"describe: a gallery image of the person."}`, `"action"`),
			Description: "Read the saved people the user mentions as @Name, or describe someone's lasting appearance from a gallery image."},
		"save_card": {Title: "Save Person", Mutates: true, Call: l.tool([]string{"save"}, l.people), InputSchema: plugin.Schema(recordID+`,
"name":{"type":"string","description":"The name the user mentions as @Name."},
"description":{"type":"string","description":"Their lasting appearance, in American English."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":12,"description":"Gallery image IDs of them; the first is the primary."},
`+recordVersion, `"id","name"`),
			Description: "Save a person the user can mention as @Name, with a description and reference images."},
		"delete_card": {Title: "Delete Person", Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool([]string{"delete"}, l.people),
			InputSchema: plugin.Schema(recordID+`,`+recordVersion, `"id","version"`), Description: "Delete a saved person. Only when the user asks."},
		"loras": {Title: "LoRAs", Call: l.lorasTool, InputSchema: plugin.Schema(readAction(`"list","info","ratings"`, "list a model's LoRAs, read one, or read the user's likes.")+`,
"model":{"type":"string","description":"list and info: the generation model."},
"name":{"type":"string","description":"info: the LoRA."}`, `"action"`),
			Description: "List the LoRAs a model can use, read one, or read the user's LoRA likes and dislikes."},
		"rate_lora": {Title: "Rate LoRA", Mutates: true, Call: l.rateTool, InputSchema: plugin.Schema(`"name":{"type":"string","description":"The LoRA."},
"rating":{"enum":["like","dislike","none"],"description":"none clears the rating."}`, `"name","rating"`),
			Description: "Like or dislike a LoRA for the user, or clear its rating."},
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

// tool reads a record tool's arguments. A tool limited to one action implies it; nil allows any.
func (l library) tool(actions []string, call func(context.Context, store.Account, recordArgs) (any, error)) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		var args recordArgs
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		if len(actions) == 1 {
			args.Action = actions[0]
		}
		if actions != nil && !slices.Contains(actions, args.Action) {
			return nil, plugin.ToolError{Message: "Choose " + strings.Join(actions, " or ")}
		}
		return call(ctx, a, args)
	}
}

func (l library) lookup(ctx context.Context, a store.Account, args recordArgs) (any, error) {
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

// record reads, saves or deletes one Library record through its route, so tools share its checks.
func (l library) record(ctx context.Context, a store.Account, kind string, args recordArgs) (any, error) {
	values := map[string]string{"kind": kind, "id": args.ID}
	if args.ID == "" {
		return nil, plugin.ToolError{Message: "Name the record's ID"}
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

func (l library) edit(ctx context.Context, a store.Account, args recordArgs) (any, error) {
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

func (l library) collection(kind string) func(context.Context, store.Account, recordArgs) (any, error) {
	return func(ctx context.Context, a store.Account, args recordArgs) (any, error) {
		if args.Action == "list" {
			return plugin.Invoke(ctx, l.list, a, http.MethodGet, "/?q="+url.QueryEscape(args.Query), map[string]string{"kind": kind}, nil)
		}
		return l.record(ctx, a, kind, args)
	}
}

func (l library) people(ctx context.Context, a store.Account, args recordArgs) (any, error) {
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
	case "ratings":
		return LoRARatings(ctx, l.Store, a.ID)
	}
	return nil, plugin.ToolError{Message: "Choose list, info or ratings"}
}

func (l library) rateTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Name   string `json:"name"`
		Rating string `json:"rating"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !a.Access.Features["loras"] {
		return nil, store.ErrForbidden
	}
	rating := &args.Rating
	if args.Rating == "none" {
		rating = nil
	}
	if err := RateLoRAs(ctx, l.Store, a.ID, []loraRating{{args.Name, rating}}); err != nil {
		return nil, plugin.ToolError{Message: "Name a LoRA and rate it like, dislike or none"}
	}
	l.Publish(a.ID, "lora.rated", []loraRating{{args.Name, rating}})
	return LoRARatings(ctx, l.Store, a.ID)
}

// modelDefaults reads the default size and steps of the models Library defines, of a kind or all.
func (l library) modelDefaults(ctx context.Context, kind string) (map[string]plugin.ModelDefaults, error) {
	out := map[string]plugin.ModelDefaults{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,coalesce(data->>'$.defaults.size',''),coalesce(data->>'$.defaults.num_inference_steps',0)
			FROM library_items WHERE owner_id=0 AND kind=? AND (?='' OR data->>'$.kind'=?)`, modelKind, kind, kind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var d plugin.ModelDefaults
			if err := rows.Scan(&id, &d.Size, &d.Steps); err != nil {
				return err
			}
			out[id] = d
		}
		return rows.Err()
	})
	return out, err
}

// peopleNames lists the names of all the account's saved people.
func (l library) peopleNames(ctx context.Context, a store.Account) ([]string, error) {
	names := []string{}
	after := ""
	for {
		page, err := entries(ctx, l.Store, a.ID, peopleKind, "", after, a, 100)
		if err != nil {
			return nil, err
		}
		for _, e := range page {
			names = append(names, e.Name)
		}
		if len(page) < 100 {
			return names, nil
		}
		after = page[len(page)-1].ID
	}
}
