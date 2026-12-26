package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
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
	userKinds  = `"models","styles","guides","loras"`
)

func readAction(actions, about string) string {
	return `"action":{"enum":[` + actions + `],"description":"` + about + `"}`
}

func (l library) tools() map[string]plugin.Tool {
	lookup := func(kinds string) json.RawMessage {
		return plugin.Schema(`"kind":{"enum":[`+kinds+`],"description":"The collection; styles hold the templates: Improve Prompt (data.kind improve), Animate with its modifiers (data.kind animate) and change (data.kind change, with an optional data.group)."},
`+queryField+`,
"id":{"type":"string","description":"Read one record with its version history."},
`+readAction(`"duplicates","unreviewed","export"`, "Leave out to search or read; duplicates lists models sharing a name; unreviewed lists records no administrator has reviewed yet, which choosers leave out; export links the collection's records as a file.")+``, `"kind"`)
	}
	tools := map[string]plugin.Tool{
		"library": {Title: "Library", Call: l.tool(l.lookup), InputSchema: lookup(userKinds),
			Description: "Search Studio Library, read one record with its history, list duplicate models or export a collection: model definitions, Improve Prompt, Animate and change templates, guides and LoRAs."},
		"edit_library": {Title: "Edit Library", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: l.tool(l.edit),
			InputSchema: plugin.Schema(readAction(`"save","patch","delete","revert","merge","restore_template","normalise","fill","review"`, "save, patch or delete a record at the version you read; review marks it reviewed after the user has read it through; revert restores an older version; fill reads a LoRA's file and source, then has the text model suggest what they leave out, and returns its record with empty fields filled, unsaved, to save at the version it returns; merge folds the duplicate models library lists (sources) into the record; restore_template puts a built-in template's own wording back at the version you read; normalise maps every record's metadata to Radiance's catalogue names.")+`,
"kind":{"enum":[`+userKinds+`],"description":"The collection."},
`+recordFields+`,
"uncensored":{"type":"boolean","description":"Only for accounts with Uncensored Models."},
"from":{"type":"integer","description":"revert: the older version to restore."},
"sources":{"type":"array","maxItems":20,"description":"merge: the duplicates to fold in.","items":{"type":"object","additionalProperties":false,"properties":{`+recordID+`,`+recordVersion+`},"required":["id","version"]}}`, `"action"`),
			Description: "Change Library records for everyone. Only when the user asks, after reading the record. patch merges data into the record's (null removes a key) and returns what changed."},
		"loras": {Title: "LoRAs", Call: l.lorasTool, InputSchema: plugin.Schema(readAction(`"list","info"`, "list a model's LoRAs or read one.")+`,
"model":{"type":"string","description":"list and info: the generation model."},
"name":{"type":"string","description":"info: the LoRA."}`, `"action"`),
			Description: "List the LoRAs a model can use or read one."},
	}
	tools["fleet"] = plugin.Tool{Title: "Fleet", Admin: true, Mutates: true, Call: l.fleetTool, InputSchema: plugin.Schema(`
"action":{"enum":["load","park","unload","pin","unpin","lora_on","lora_off","reload"],"description":"Load, park, unload, pin or unpin a Radiance model, turn a LoRA Studio manages on or off in Radiance, or reload Radiance's fleet file."},
"name":{"type":"string","description":"The model or LoRA (not needed for reload)."}`, `"action"`),
		Description: "Load, park, unload, pin or unpin a Radiance model, turn a managed LoRA on or off, or reload Radiance. Only when the user asks."}
	// Model and LoRA files are managed only where Studio runs beside Radiance's files.
	if l.Agent != nil {
		tools["install"] = plugin.Tool{Title: "Install", Admin: true, Mutates: true, Call: l.installTool, InputSchema: plugin.Schema(`
"link":{"type":"string","description":"An HTTPS link: a Civitai model page or download link, or a file's, such as on Hugging Face."},
"kind":{"enum":["lora","model"],"description":"Whether it is a LoRA or a model; not needed for a Civitai link."}`, `"link"`),
			Description: "Install a model or LoRA from its link, as Library's New does: Studio downloads it and records it Not Reviewed; a LoRA is filled in from its file, and a model joins Radiance if Radiance can serve it. Only when the user asks; Activity follows the download, so never poll."}
		tools["hugging_face"] = plugin.Tool{Title: "Hugging Face", Admin: true, Call: l.hubTool, InputSchema: plugin.Schema(`
"action":{"enum":["search","files"],"description":"search finds repositories, most downloaded first; files lists a repository's files Radiance can load, with their sizes and links."},
"query":{"type":"string","description":"search: what to look for."},
"kind":{"enum":["lora","model"],"description":"search: LoRAs only, or anything; files: model gives each file the cards it needs."},
"repo":{"type":"string","description":"files: the repository, as owner/name."}`, `"action"`),
			Description: "Search Hugging Face for a model or LoRA, then list a repository's files, as Library's New does; install one by its link with install."}
		tools["library_files"] = plugin.Tool{Title: "Library Files", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: l.filesTool,
			InputSchema: plugin.Schema(readAction(`"list","download","cancel","remove","rename","checksum","fleet","suggest_fleet","set_fleet","remove_fleet","radiance_config"`, "list downloads and disk space, with the files a query matches; download installs a model or LoRA file from a link; cancel stops a download; remove deletes a file for good; rename renames one; checksum reads its SHA-256; fleet reads Radiance's fleet file; suggest_fleet works out an entry for a file in the models folder, by its path, from its size and the cards; set_fleet adds or edits one entry; remove_fleet removes one; radiance_config reads the full radiance.yaml text, or validates, writes and reloads it when text and version are given.")+`,
`+queryField+`,
"url":{"type":"string","description":"download: an HTTPS link, such as a Hugging Face or Civitai file's."},
"directory":{"enum":["loras","models"],"description":"download, remove, rename and checksum: the file's folder."},
"name":{"type":"string","description":"The file's name, or set_fleet and remove_fleet: the entry's."},
"new_name":{"type":"string","description":"rename: the file's new name."},
"sha256":{"type":"string","description":"download: the checksum its source publishes."},
"id":{"type":"string","description":"cancel: the download."},
"path":{"type":"string","description":"suggest_fleet: the model file's path, as list gives it."},
"version":{"type":"string","description":"set_fleet, remove_fleet and radiance_config write: the version read."},
"text":{"type":"string","description":"radiance_config: leave out to read, or pass the full radiance.yaml YAML to validate, save and reload."},
"entry":{"type":"object","description":"set_fleet: the entry's fields as fleet lists them (model, pool, tp, aliases, priority, pin, loraDir, maxLoras, variants, metadata)."}`, `"action"`),
			Description: "Install, rename or remove model and LoRA files, follow or cancel their downloads, check a file's checksum, or edit Radiance's fleet file. Only when the user asks; never poll."}
	}
	return tools
}

func (l library) fleetTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string `json:"action"`
		Name   string `json:"name"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "reload":
		return plugin.Invoke(ctx, l.reloadRadiance, a, http.MethodPost, "/", nil, nil)
	case "lora_on", "lora_off":
		method := http.MethodPost
		if args.Action == "lora_off" {
			method = http.MethodDelete
		}
		return plugin.Invoke(ctx, l.changeAdapter, a, method, "/", nil, map[string]string{"id": args.Name})
	}
	if args.Name == "" {
		return nil, plugin.ToolError{Message: "Name the model or LoRA"}
	}
	return plugin.Invoke(ctx, l.modelAction, a, http.MethodPost, "/", map[string]string{"name": args.Name, "action": args.Action}, nil)
}

func (l library) filesTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action    string          `json:"action"`
		Query     string          `json:"query"`
		URL       string          `json:"url"`
		Directory string          `json:"directory"`
		Name      string          `json:"name"`
		Path      string          `json:"path"`
		SHA256    string          `json:"sha256"`
		ID        string          `json:"id"`
		NewName   string          `json:"new_name"`
		Version   string          `json:"version"`
		Text      *string         `json:"text"`
		Entry     json.RawMessage `json:"entry"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	file := map[string]string{"directory": args.Directory, "name": args.Name}
	switch args.Action {
	case "list":
		listed, err := plugin.Invoke(ctx, l.files, a, http.MethodGet, "/", nil, nil)
		if err != nil {
			return nil, err
		}
		encoded, err := json.Marshal(listed)
		if err != nil {
			return nil, err
		}
		var listing fileListing
		if err := json.Unmarshal(encoded, &listing); err != nil {
			return nil, err
		}
		// Every file would flood the reply, so only the ones asked for are listed.
		query := strings.ToLower(strings.TrimSpace(args.Query))
		files := []listedFile{}
		for _, file := range listing.Files {
			if query != "" && strings.Contains(strings.ToLower(file.Name), query) {
				file.Metadata = nil
				files = append(files, file)
			}
		}
		listing.Files = files
		return listing, nil
	case "download":
		return plugin.Invoke(ctx, l.addFile, a, http.MethodPost, "/", nil,
			map[string]string{"url": args.URL, "directory": args.Directory, "name": args.Name, "sha256": args.SHA256})
	case "cancel":
		return plugin.Invoke(ctx, l.cancelDownload, a, http.MethodDelete, "/", map[string]string{"id": args.ID}, nil)
	case "remove":
		return plugin.Invoke(ctx, l.removeFile, a, http.MethodDelete, "/", file, nil)
	case "rename":
		return plugin.Invoke(ctx, l.renameFile, a, http.MethodPatch, "/", file, map[string]string{"name": args.NewName})
	case "checksum":
		return plugin.Invoke(ctx, l.checksum, a, http.MethodPost, "/", nil, map[string]string{"directory": args.Directory, "name": args.Name})
	case "fleet":
		return plugin.Invoke(ctx, l.fleet, a, http.MethodGet, "/", nil, nil)
	case "suggest_fleet":
		return plugin.Invoke(ctx, l.suggestFleet, a, http.MethodGet, "/?path="+url.QueryEscape(args.Path), nil, nil)
	case "set_fleet":
		var change map[string]any
		if len(args.Entry) > 0 {
			if err := json.Unmarshal(args.Entry, &change); err != nil {
				return nil, plugin.ToolError{Message: "Give the entry as an object"}
			}
		}
		if change == nil {
			change = map[string]any{}
		}
		change["version"] = args.Version
		return plugin.Invoke(ctx, l.setFleetModel, a, http.MethodPut, "/", map[string]string{"name": args.Name}, change)
	case "remove_fleet":
		return plugin.Invoke(ctx, l.removeFleetModel, a, http.MethodDelete, "/?version="+url.QueryEscape(args.Version), map[string]string{"name": args.Name}, nil)
	case "radiance_config":
		if args.Text == nil {
			return plugin.Invoke(ctx, l.fleetConfig, a, http.MethodGet, "/", nil, nil)
		}
		return plugin.Invoke(ctx, l.saveFleetConfig, a, http.MethodPut, "/", nil, fleetConfigChange{Version: args.Version, Text: *args.Text})
	}
	return nil, plugin.Choose([]string{"list", "download", "cancel", "remove", "rename", "checksum", "fleet", "suggest_fleet", "set_fleet", "remove_fleet", "radiance_config"})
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

// tool reads a record tool's arguments.
func (l library) tool(call func(context.Context, store.Account, recordArgs) (any, error)) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		var args recordArgs
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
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
	switch args.Action {
	case "duplicates":
		return plugin.Invoke(ctx, l.duplicates, a, http.MethodGet, "/", map[string]string{"kind": args.Kind}, nil)
	case "unreviewed":
		return unreviewed(ctx, l.Store, owner, args.Kind, a)
	case "export":
		// An MCP client receives this as a link it can open without signing in.
		return map[string]string{"archive": exportPath + args.Kind}, nil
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
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}

func (l library) edit(ctx context.Context, a store.Account, args recordArgs) (any, error) {
	switch args.Action {
	case "patch":
		return l.patch(ctx, a, args)
	case "merge":
		return plugin.Invoke(ctx, l.merge, a, http.MethodPost, "/", map[string]string{"kind": args.Kind},
			map[string]any{"target": mergeEntry{ID: args.ID, Version: args.Version}, "sources": args.Sources})
	case "revert":
		return plugin.Invoke(ctx, l.revert, a, http.MethodPost, "/", map[string]string{"kind": args.Kind, "id": args.ID},
			map[string]int64{"version": args.Version, "from": args.From})
	case "restore_template":
		return plugin.Invoke(ctx, l.restoreTemplate, a, http.MethodPost, "/", map[string]string{"id": args.ID}, map[string]int64{"version": args.Version})
	case "normalise":
		return plugin.Invoke(ctx, l.normaliseRoute, a, http.MethodPost, "/", nil, nil)
	case "fill":
		return plugin.Invoke(ctx, l.fill, a, http.MethodPost, "/", map[string]string{"id": args.ID}, nil)
	case "review":
		return plugin.Invoke(ctx, l.markReviewed, a, http.MethodPost, "/", map[string]string{"kind": args.Kind, "id": args.ID}, nil)
	}
	return l.record(ctx, a, args.Kind, args)
}

// exportPath is where a collection's export is served, before its kind.
const exportPath = "/api/library/export/"

// patch merges changes into a record's data, as a JSON merge patch, and saves it at the version
// read, answering with the saved record and what changed.
func (l library) patch(ctx context.Context, a store.Account, args recordArgs) (any, error) {
	values := map[string]string{"kind": args.Kind, "id": args.ID}
	read, err := plugin.Invoke(ctx, l.item, a, http.MethodGet, "/", values, nil)
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(read)
	if err != nil {
		return nil, err
	}
	var current Entry
	if err := json.Unmarshal(encoded, &current); err != nil {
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
	saved, err := plugin.Invoke(ctx, l.item, a, http.MethodPut, "/", values, Entry{Name: cmp.Or(args.Name, current.Name),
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
	}
	return nil, plugin.Choose([]string{"list", "info"})
}

// loraList is a model's LoRAs as the assistant chooses from them, without those no administrator
// has reviewed: each one's name and the start of its description; info reads the rest.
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
			Metadata struct{ Studio struct{ Description string } }
		}
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	k, err := LoadLoRAs(ctx, l.Store)
	if err != nil {
		return nil, err
	}
	unreviewed, err := l.Store.Unreviewed(ctx, "loras")
	if err != nil {
		return nil, err
	}
	type lora struct {
		Name          string    `json:"name"`
		Description   string    `json:"description,omitempty"`
		Strength      float64   `json:"strength,omitempty"`
		StrengthRange []float64 `json:"strengthRange,omitempty"`
		// EditOnly is a LoRA only edits and outpainting take.
		EditOnly bool `json:"editOnly,omitempty"`
	}
	out := make([]lora, 0, len(list.Data))
	for _, d := range list.Data {
		if unreviewed[d.ID] {
			continue
		}
		description := []rune(d.Metadata.Studio.Description)
		if len(description) > 160 {
			description = append(description[:160], '…')
		}
		rec := k.Of(d.ID)
		out = append(out, lora{
			Name:          d.ID,
			Description:   string(description),
			Strength:      rec.Strength,
			StrengthRange: rec.StrengthRange,
			EditOnly:      rec.Role == RoleEdit,
		})
	}
	return out, nil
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

func (l library) hubTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action string `json:"action"`
		Query  string `json:"query"`
		Kind   string `json:"kind"`
		Repo   string `json:"repo"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "search":
		return plugin.Invoke(ctx, l.searchHub, a, http.MethodGet, "/?"+url.Values{"q": {args.Query}, "kind": {args.Kind}}.Encode(), nil, nil)
	case "files":
		return plugin.Invoke(ctx, l.hubRepoFiles, a, http.MethodGet, "/?"+url.Values{"repo": {args.Repo}, "kind": {args.Kind}}.Encode(), nil, nil)
	default:
		return nil, plugin.Choose([]string{"search", "files"})
	}
}

func (l library) installTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var form installForm
	if err := plugin.Arguments(raw, &form); err != nil {
		return nil, err
	}
	return plugin.Invoke(ctx, l.install, a, http.MethodPost, "/", nil, form)
}
