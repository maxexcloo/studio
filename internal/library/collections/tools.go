package collections

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/details"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

const (
	recordID      = `"id":{"type":"string","description":"The record's ID."}`
	recordVersion = `"version":{"type":"integer","minimum":0,"description":"The version you read; 0 creates a record."}`
	recordFields  = recordID + `,
"name":{"type":"string","description":"Its display name."},
"description":{"type":"string","description":"What it is for. Dream designs ideas around what a model's or LoRA's says it does best."},
"data":{"type":"object","description":"Its settings, as library returns them. A model's speed (fast or quality) classes it over its card, and enabled false turns it off; uncensoredVersion names the model that stands in for it for accounts that prefer uncensored models (Prefer Uncensored), and dream true or false is Use in Dream, unset letting a local model in and keeping a cloud one out. A cloud model's cloud holds what it takes where Studio's own list is wrong or silent: edit, references, startFrame, endFrame, audio, length (minFrames, maxFrames, frameStep, fps), aspects, qualities, resolutions and endResolutions, each replacing what Studio knows. A guide's format is prose or sections (a timeline of numbered shots, then sound and music), and cuts true says the model's clips hold people and places across a cut. A LoRA's role is character, concept, edit, enhancer, motion, pose, speed or style; its triggers and guidance say how to prompt it."},
` + recordVersion
	userKinds = `"models","styles","guides","loras"`
)

// Tools read and change records.
func (s *Service) Tools() map[string]plugin.Tool {
	lookup := func(kinds string) json.RawMessage {
		return plugin.Schema(`"kind":{"enum":[`+kinds+`],"description":"The collection; styles hold the templates: Improve Prompt (data.kind improve), Animate with its modifiers (data.kind animate) and change (data.kind change). Animate and change templates sit in a folder, data.group, unless data.open leads the menu above them and finds its idea in the picture; data.dynamic adapts one to each picture, data.fresh also keeps apart from recent work, and data.pick chooses among its folder's. An Animate template whose data.actions is extend is for carrying on a clip alone, and animate for an image alone. Its data.speech says who talks (open leaves it to the scene, talk, silent, or asked as its words say; unset reads its words); a modifier's data.needs is cuts or sound, which the video model must have, and data.opposes the ID of a modifier it can't join; a change template's data.aspect is the shape Recreate makes, such as 9:16."},
`+core.QueryField+`,
"id":{"type":"string","description":"Read one record with its version history."},
`+core.ReadAction(`"duplicates","unreviewed","export"`, "Leave out to search or read; duplicates lists models sharing a name; unreviewed lists records no administrator has reviewed yet, which choosers leave out; export links the collection's records as a file.")+``, `"kind"`)
	}
	return map[string]plugin.Tool{
		"library": {Title: "Library", Call: s.tool(s.lookup), InputSchema: lookup(userKinds),
			Description: "Search Studio Library, read one record with its history, list duplicate models or export a collection: model definitions, Improve Prompt, Animate and change templates, guides and LoRAs."},
		"edit_library": {Title: "Edit Library", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.tool(s.edit),
			InputSchema: plugin.Schema(core.ReadAction(`"save","patch","delete","revert","merge","restore_template","normalise","fill","review"`, "save, patch or delete a record at the version you read; review marks it reviewed after the user has read it through; revert restores an older version; fill reads a LoRA's file and source, then has the text model suggest what they leave out, and returns its record with empty fields filled, unsaved, to save at the version it returns; merge folds the duplicate models library lists (sources) into the record; restore_template puts a built-in template's own wording back at the version you read; normalise maps every record's metadata to Radiance's catalogue names.")+`,
"kind":{"enum":[`+userKinds+`],"description":"The collection."},
`+recordFields+`,
"uncensored":{"type":"boolean","description":"Only for accounts with Uncensored Models."},
"from":{"type":"integer","description":"revert: the older version to restore."},
"sources":{"type":"array","maxItems":20,"description":"merge: the duplicates to fold in.","items":{"type":"object","additionalProperties":false,"properties":{`+recordID+`,`+recordVersion+`},"required":["id","version"]}}`, `"action"`),
			Description: "Change Library records for everyone. Only when the user asks, after reading the record. patch merges data into the record's (null removes a key) and returns what changed."},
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
	Sources     []mergeEntry    `json:"sources"`
}

func (args recordArgs) ref() recordRef { return recordRef{core.Collection{Kind: args.Kind}, args.ID} }

// tool reads a record tool's arguments.
func (s *Service) tool(call func(context.Context, accounts.Account, recordArgs) (any, error)) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
		var args recordArgs
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		return call(ctx, a, args)
	}
}

func (s *Service) lookup(ctx context.Context, a accounts.Account, args recordArgs) (any, error) {
	if len(args.Query) > 512 {
		return nil, plugin.ToolError{Message: "Keep the query under 512 bytes"}
	}
	owner, ok := s.scope(args.Kind, a)
	if !ok {
		return nil, accounts.ErrForbidden
	}
	switch args.Action {
	case "duplicates":
		return s.Duplicates(ctx, a, core.Collection{Kind: args.Kind})
	case "unreviewed":
		return records.Unreviewed(ctx, s.Store, owner, args.Kind, a)
	case "export":
		// An MCP client receives this as a link it can open without signing in.
		return map[string]string{"archive": exportPath + args.Kind}, nil
	}
	if args.ID == "" {
		return records.Entries(ctx, s.Store, owner, args.Kind, args.Query, "", a, 20)
	}
	record, err := s.Item(ctx, a, args.ref())
	if err != nil {
		return nil, err
	}
	history, err := s.Versions(ctx, a, historyQuery{recordRef: args.ref()})
	return map[string]any{"record": record, "history": history}, err
}

func (s *Service) edit(ctx context.Context, a accounts.Account, args recordArgs) (any, error) {
	switch args.Action {
	case "patch":
		return s.patch(ctx, a, args)
	case "merge":
		return s.Merge(ctx, a, mergeForm{core.Collection{Kind: args.Kind}, mergeEntry{ID: args.ID, Version: args.Version}, args.Sources})
	case "revert":
		return s.revert(ctx, a, revertForm{args.ref(), args.Version, args.From})
	case "restore_template":
		return s.templates.Restore(ctx, a, templates.RestoreForm{ID: args.ID, Version: args.Version})
	case "normalise":
		return s.References.Apply(ctx, a, plugin.None{})
	case "fill":
		return s.details.Fill(ctx, a, details.LoRAID{ID: args.ID})
	case "review":
		return s.MarkReviewed(ctx, a, args.ref())
	case "save", "delete":
		if args.ID == "" {
			return nil, plugin.ToolError{Message: "Name the record's ID"}
		}
		if args.Action == "delete" {
			return s.Delete(ctx, a, deletion{args.ref(), strconv.FormatInt(args.Version, 10)})
		}
		return s.saveItem(ctx, a, args.ref(), records.Entry{Name: args.Name, Description: args.Description,
			Data: args.Data, Uncensored: args.Uncensored, Version: args.Version})
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}

// exportPath is where a collection's export is served, before its kind.
const exportPath = "/api/library/export/"

// patch merges changes into a record's data, as a JSON merge patch, and saves it at the version
// read, answering with the saved record and what changed.
func (s *Service) patch(ctx context.Context, a accounts.Account, args recordArgs) (any, error) {
	current, err := s.Item(ctx, a, args.ref())
	if err != nil {
		return nil, err
	}
	var before, changes any
	if err := json.Unmarshal(current.Data, &before); err != nil {
		return nil, err
	}
	if len(args.Data) > 0 {
		if err := json.Unmarshal(args.Data, &changes); err != nil {
			return nil, err
		}
	}
	after := before
	if changes != nil {
		after = mergePatch(before, changes)
	}
	data, err := json.Marshal(after)
	if err != nil {
		return nil, err
	}
	saved, err := s.saveItem(ctx, a, args.ref(), records.Entry{Name: cmp.Or(args.Name, current.Name),
		Description: cmp.Or(args.Description, current.Description), Data: data, Uncensored: current.Uncensored, Version: args.Version})
	if err != nil {
		return nil, err
	}
	was, now := map[string]string{}, map[string]string{}
	flatten("", before, was)
	flatten("", after, now)
	diff := []string{}
	for _, key := range slices.Sorted(maps.Keys(was)) {
		if now[key] != was[key] {
			diff = append(diff, "- "+key+": "+was[key])
		}
	}
	for _, key := range slices.Sorted(maps.Keys(now)) {
		if now[key] != was[key] {
			diff = append(diff, "+ "+key+": "+now[key])
		}
	}
	return map[string]any{"record": saved, "diff": diff}, nil
}

// mergePatch applies a JSON merge patch (RFC 7386): objects merge key by key, null removes a key
// and any other value replaces what was there.
func mergePatch(target, patch any) any {
	changes, ok := patch.(map[string]any)
	if !ok {
		return patch
	}
	merged := map[string]any{}
	if current, ok := target.(map[string]any); ok {
		maps.Copy(merged, current)
	}
	for key, value := range changes {
		if value == nil {
			delete(merged, key)
		} else {
			merged[key] = mergePatch(merged[key], value)
		}
	}
	return merged
}

// flatten lists a JSON value's leaves by dotted path, each as JSON.
func flatten(path string, value any, out map[string]string) {
	object, ok := value.(map[string]any)
	if !ok || len(object) == 0 {
		leaf, _ := json.Marshal(value)
		out[path] = string(leaf)
		return
	}
	for key, child := range object {
		flatten(strings.TrimPrefix(path+"."+key, "."), child, out)
	}
}
