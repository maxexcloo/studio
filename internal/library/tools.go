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
	userKinds  = `"models","styles","guides","shared-presets","loras"`
)

func readAction(actions, about string) string {
	return `"action":{"enum":[` + actions + `],"description":"` + about + `"}`
}

func (l library) tools() map[string]plugin.Tool {
	lookup := func(kinds string) json.RawMessage {
		return plugin.Schema(`"kind":{"enum":[`+kinds+`],"description":"The collection; styles hold the templates: Improve Prompt (data.kind improve), Animate with its modifiers (data.kind animate) and change (data.kind change, with an optional data.group)."},
`+queryField+`,
"id":{"type":"string","description":"Read one record with its version history."}`, `"kind"`)
	}
	return map[string]plugin.Tool{
		"library": {Title: "Library", Call: l.tool(nil, l.lookup), InputSchema: lookup(userKinds), AdminSchema: lookup(userKinds + `,"profiles"`),
			Description: "Search Studio Library or read one record with its history: model definitions, Improve Prompt, Animate and change templates, guides, shared presets and LoRAs."},
		"edit_library": {Title: "Edit Library", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool(nil, l.edit),
			InputSchema: plugin.Schema(readAction(`"save","delete","revert"`, "save or delete a record at the version you read, or restore an older version.")+`,
"kind":{"enum":[`+userKinds+`,"profiles"],"description":"The collection."},
`+recordFields+`,
"uncensored":{"type":"boolean","description":"Only for accounts with Uncensored Models."},
"from":{"type":"integer","description":"revert: the older version to restore."}`, `"action"`),
			Description: "Change Library records for everyone. Only when the user asks, after reading the record."},
		"presets": {Title: "Presets", Call: l.tool([]string{"list", "get"}, l.collection(presetKind)),
			InputSchema: plugin.Schema(readAction(`"list","get"`, "list the presets or read one.")+`,`+queryField+`,`+recordID, `"action"`),
			Description: "List or read the user's generation presets, including LoRA stack presets."},
		"save_preset": {Title: "Save Preset", Mutates: true, Call: l.tool([]string{"save"}, l.collection(presetKind)), InputSchema: plugin.Schema(recordFields, `"id","name","data"`),
			Description: "Save a generation preset: data holds model and the request settings; a LoRA stack preset has parts [\"loras\"], a family and loras."},
		"delete_preset": {Title: "Delete Preset", Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool([]string{"delete"}, l.collection(presetKind)),
			InputSchema: plugin.Schema(recordID+`,`+recordVersion, `"id","version"`), Description: "Delete one of the user's presets. Only when the user asks."},
		"loras": {Title: "LoRAs", Call: l.lorasTool, InputSchema: plugin.Schema(readAction(`"list","info","ratings"`, "list a model's LoRAs, read one, or read the user's stars and hides.")+`,
"model":{"type":"string","description":"list and info: the generation model."},
"name":{"type":"string","description":"info: the LoRA."}`, `"action"`),
			Description: "List the LoRAs a model can use, read one, or read the user's starred and hidden LoRAs."},
		"rate_lora": {Title: "Rate LoRA", Mutates: true, Call: l.rateTool, InputSchema: plugin.Schema(`"name":{"type":"string","description":"The LoRA."},
"rating":{"enum":["star","hide","none"],"description":"none clears the rating."}`, `"name","rating"`),
			Description: "Star or hide a LoRA for the user, or clear its rating."},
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
	owner, ok := l.scope(args.Kind, a)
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
		return nil, store.FeatureError("loras")
	}
	switch args.Action {
	case "list":
		return l.loraList(ctx, a, args.Model)
	case "info":
		return plugin.Invoke(ctx, l.adapterInfo, a, http.MethodGet, "/?model="+url.QueryEscape(args.Model)+"&id="+url.QueryEscape(args.Name), nil, nil)
	case "ratings":
		return LoRARatings(ctx, l.Store, a.ID)
	}
	return nil, plugin.ToolError{Message: "Choose list, info or ratings"}
}

// loraList is a model's LoRAs as the assistant chooses from them: each one's name, family and the
// start of its description; info reads the rest.
func (l library) loraList(ctx context.Context, a store.Account, model string) (any, error) {
	result, err := plugin.Invoke(ctx, l.loras, a, http.MethodGet, "/?model="+url.QueryEscape(model), nil, nil)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	var list struct {
		Data []struct {
			ID       string
			Family   string
			Metadata struct{ Studio struct{ Description string } }
		}
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	type lora struct {
		Name        string `json:"name"`
		Family      string `json:"family,omitempty"`
		Description string `json:"description,omitempty"`
	}
	out := make([]lora, 0, len(list.Data))
	for _, d := range list.Data {
		description := []rune(d.Metadata.Studio.Description)
		if len(description) > 160 {
			description = append(description[:160], '…')
		}
		out = append(out, lora{d.ID, d.Family, string(description)})
	}
	return out, nil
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
		return nil, store.FeatureError("loras")
	}
	rating := &args.Rating
	if args.Rating == "none" {
		rating = nil
	}
	if err := RateLoRAs(ctx, l.Store, a.ID, []loraRating{{args.Name, rating}}); err != nil {
		return nil, plugin.ToolError{Message: "Name a LoRA and rate it star, hide or none"}
	}
	l.Publish(a.ID, "lora.rated", []loraRating{{args.Name, rating}})
	return LoRARatings(ctx, l.Store, a.ID)
}

// ModelDefault is the default size and steps of a model Library defines, and its guidance, the
// larger of guidance_scale and true_cfg_scale; 0 where it sets none.
type ModelDefault struct {
	Size     string
	Steps    int
	Guidance float64
}

// ModelDefaults reads the defaults of every model Library defines.
func ModelDefaults(ctx context.Context, db *store.Store) (map[string]ModelDefault, error) {
	out := map[string]ModelDefault{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,coalesce(data->>'$.defaults.size',''),coalesce(data->>'$.defaults.num_inference_steps',0),
			max(coalesce(data->>'$.defaults.guidance_scale',0),coalesce(data->>'$.defaults.true_cfg_scale',0))
			FROM library_items WHERE owner_id=0 AND kind=?`, modelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var d ModelDefault
			if err := rows.Scan(&id, &d.Size, &d.Steps, &d.Guidance); err != nil {
				return err
			}
			out[id] = d
		}
		return rows.Err()
	})
	return out, err
}
