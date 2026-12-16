package people

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	recordID      = `"id":{"type":"string","description":"The record's ID."}`
	recordVersion = `"version":{"type":"integer","minimum":0,"description":"The version you read; 0 creates a record."}`
)

type args struct {
	Action      string  `json:"action"`
	Query       string  `json:"query"`
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Version     int64   `json:"version"`
	References  []int64 `json:"references"`
	Image       int64   `json:"image"`
}

func (l people) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"people": {Title: "People", Call: l.tool(""), InputSchema: plugin.Schema(`"action":{"enum":["list","get","describe"],"description":"list saved people, read one, or describe a person's appearance from an image."},
"query":{"type":"string","description":"Words to search for."},`+recordID+`,
"image":{"type":"integer","description":"describe: a gallery image of the person."}`, `"action"`),
			Description: "Read the saved people the user mentions as @Name, or describe someone's lasting appearance from a gallery image."},
		"save_person": {Title: "Save Person", Mutates: true, Call: l.tool("save"), InputSchema: plugin.Schema(recordID+`,
"name":{"type":"string","description":"The name the user mentions as @Name."},
"description":{"type":"string","description":"Their lasting appearance, in American English."},
"references":{"type":"array","items":{"type":"integer"},"maxItems":12,"description":"Gallery image IDs of them; the first is the primary."},
`+recordVersion, `"id","name"`),
			Description: "Save a person the user can mention as @Name, with a description and reference images."},
		"delete_person": {Title: "Delete Person", Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool("delete"),
			InputSchema: plugin.Schema(recordID+`,`+recordVersion, `"id","version"`), Description: "Delete a saved person. Only when the user asks."},
	}
}

// tool reads a people tool's arguments; action, when set, is the only one it takes. Records go
// through Library's routes, so tools share their checks.
func (l people) tool(action string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		var in args
		if err := plugin.Arguments(raw, &in); err != nil {
			return nil, err
		}
		if action != "" {
			in.Action = action
		} else if !slices.Contains([]string{"list", "get", "describe"}, in.Action) {
			return nil, plugin.ToolError{Message: "Choose list, get or describe"}
		}
		if !a.Access.Features["people"] {
			return nil, store.FeatureError("people")
		}
		values := map[string]string{"kind": "people", "id": in.ID}
		switch in.Action {
		case "list":
			return plugin.Invoke(ctx, l.Library.List, a, http.MethodGet, "/?q="+url.QueryEscape(in.Query), values, nil)
		case "describe":
			description, err := l.describePerson(ctx, a, in.Image)
			if err != nil {
				return nil, err
			}
			return map[string]string{"description": description}, nil
		}
		if in.ID == "" {
			return nil, plugin.ToolError{Message: "Name the record's ID"}
		}
		switch in.Action {
		case "get":
			return plugin.Invoke(ctx, l.Library.Item, a, http.MethodGet, "/", values, nil)
		case "save":
			references := in.References
			if references == nil {
				references = []int64{}
			}
			data, _ := json.Marshal(map[string]any{"referenceIds": references})
			return plugin.Invoke(ctx, l.Library.Item, a, http.MethodPut, "/", values, map[string]any{
				"name": in.Name, "description": in.Description, "data": json.RawMessage(data), "version": in.Version})
		case "delete":
			return plugin.Invoke(ctx, l.Library.Item, a, http.MethodDelete, fmt.Sprintf("/?version=%d", in.Version), values, nil)
		}
		return nil, plugin.ToolError{Message: "Unknown action " + in.Action}
	}
}
