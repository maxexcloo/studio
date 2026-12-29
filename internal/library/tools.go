package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	recordID      = `"id":{"type":"string","description":"The record's ID."}`
	recordVersion = `"version":{"type":"integer","minimum":0,"description":"The version you read; 0 creates a record."}`
	recordFields  = recordID + `,
"name":{"type":"string","description":"Its display name."},
"description":{"type":"string","description":"What it is for. Dream designs ideas around what a model's or LoRA's says it does best."},
"data":{"type":"object","description":"Its settings, as library returns them. A model's speed (fast or quality) classes it over its card, and enabled false turns it off. A LoRA's role is character, concept, edit, enhancer, motion, pose, speed or style; its triggers and guidance say how to prompt it."},
` + recordVersion
	queryField = `"query":{"type":"string","description":"Words to search for."}`
	userKinds  = `"models","styles","guides","loras"`
)

func readAction(actions, about string) string {
	return `"action":{"enum":[` + actions + `],"description":"` + about + `"}`
}

func (l library) tools() map[string]plugin.Tool {
	lookup := func(kinds string) json.RawMessage {
		return plugin.Schema(`"kind":{"enum":[`+kinds+`],"description":"The collection; styles hold the templates: Improve Prompt (data.kind improve), Animate with its modifiers (data.kind animate) and change (data.kind change). Animate and change templates sit in a folder, data.group; data.dynamic adapts one to each picture."},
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
		"loras": {Title: "LoRAs", Call: l.lorasTool, InputSchema: plugin.Schema(readAction(`"list","info"`, "list a model's LoRAs, or read one.")+`,
"model":{"type":"string","description":"list and info: the generation model."},
"name":{"type":"string","description":"info: the LoRA."}`, `"action"`),
			Description: "List the LoRAs a model can use, or read one."},
	}
	maps.Copy(tools, l.recipeTools())
	tools["fleet"] = plugin.Tool{Title: "Fleet", Admin: true, Mutates: true, Call: l.fleetTool, InputSchema: plugin.Schema(`
"action":{"enum":["load","park","unload","pin","unpin","lora_on","lora_off","reload"],"description":"Load, park, unload, pin or unpin a Radiance model, turn a LoRA Studio manages on or off in Radiance, or reload Radiance's fleet file."},
"name":{"type":"string","description":"The model or LoRA (not needed for reload)."}`, `"action"`),
		Description: "Load, park, unload, pin or unpin a Radiance model, turn a managed LoRA on or off, or reload Radiance. Only when the user asks."}
	// Model and LoRA files are managed only where Studio runs beside Radiance's files.
	if l.Agent != nil {
		tools["install"] = plugin.Tool{Title: "Install", Admin: true, Mutates: true, Asks: asksInstall, Call: l.installTool, InputSchema: plugin.Schema(`
"link":{"type":"string","description":"An HTTPS link: a Civitai model page or download link, or a file's, such as on Hugging Face."},
"kind":{"enum":["lora","model"],"description":"Whether it is a LoRA or a model; not needed for a Civitai link."},
"model_dir":{"type":"string","description":"A model's folder, one of library_files list's modelDirs; the first when left out."}`, `"link"`),
			Description: "Install a model or LoRA from its link, as Library's New does: Studio downloads it and records it Not Reviewed; a LoRA is filled in from its file, and a model joins Radiance if Radiance can serve it. Only when the user asks; Activity follows the download, so never poll."}
		tools["hugging_face"] = plugin.Tool{Title: "Hugging Face", Admin: true, Call: l.hubTool, InputSchema: plugin.Schema(`
"action":{"enum":["search","files"],"description":"search finds repositories, most downloaded first; files lists a repository's files Radiance can load, with their sizes and links."},
"query":{"type":"string","description":"search: what to look for."},
"kind":{"enum":["lora","model"],"description":"search: LoRAs only, or anything; files: model gives each file the cards it needs."},
"repo":{"type":"string","description":"files: the repository, as owner/name."}`, `"action"`),
			Description: "Search Hugging Face for a model or LoRA, then list a repository's files, as Library's New does; install one by its link with install."}
		tools["library_files"] = plugin.Tool{Title: "Library Files", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: l.filesTool,
			InputSchema: plugin.Schema(readAction(`"list","download","cancel","remove","rename","move","checksum","fleet","suggest_fleet","set_fleet","remove_fleet","radiance_config"`, "list downloads and disk space, with the files a query matches; download installs a model or LoRA file from a link; cancel stops a download or move; remove deletes a file for good; rename renames one; move takes a model file to another models folder, its fleet entry with it; checksum reads its SHA-256; fleet reads Radiance's fleet file; suggest_fleet works out an entry for a file in the models folder, by its path, from its size and the cards; set_fleet adds or edits one entry; remove_fleet removes one; radiance_config reads the full radiance.yaml text, or validates, writes and reloads it when text and version are given.")+`,
`+queryField+`,
"url":{"type":"string","description":"download: an HTTPS link, such as a Hugging Face or Civitai file's."},
"directory":{"enum":["loras","models"],"description":"download, remove, rename and checksum: the file's folder."},
"model_dir":{"type":"string","description":"The models folder, one of list's modelDirs: where download puts a model, the first when left out; or where the file is, needed only for a name in several."},
"to":{"type":"string","description":"move: the models folder to move to, one of list's modelDirs."},
"name":{"type":"string","description":"The file's name, or set_fleet and remove_fleet: the entry's."},
"new_name":{"type":"string","description":"rename: the file's new name."},
"sha256":{"type":"string","description":"download: the checksum its source publishes."},
"id":{"type":"string","description":"cancel: the download."},
"path":{"type":"string","description":"suggest_fleet: the model file's path, as list gives it."},
"version":{"type":"string","description":"set_fleet, remove_fleet and radiance_config write: the version read."},
"text":{"type":"string","description":"radiance_config: leave out to read, or pass the full radiance.yaml YAML to validate, save and reload."},
"entry":{"type":"object","description":"set_fleet: the entry's fields as fleet lists them (model, pool, tp, aliases, priority, pin, loraDir, maxLoras, variants, metadata)."}`, `"action"`),
			Description: "Install, rename, move or remove model and LoRA files, follow or cancel their downloads, check a file's checksum, or edit Radiance's fleet file. Only when the user asks; never poll."}
	}
	return tools
}

// asksInstall holds every install in Chat until the administrator allows it, since what Chat reads for
// them could ask for one.
func asksInstall(json.RawMessage) bool { return true }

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
		return l.reloadRadiance(ctx, a, plugin.None{})
	case "lora_on", "lora_off":
		return l.setAdapter(ctx, a, args.Name, args.Action == "lora_on")
	}
	if args.Name == "" {
		return nil, plugin.ToolError{Message: "Name the model or LoRA"}
	}
	return l.modelAction(ctx, a, modelActionForm{args.Name, args.Action})
}

func (l library) filesTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action    string          `json:"action"`
		Query     string          `json:"query"`
		URL       string          `json:"url"`
		Directory string          `json:"directory"`
		ModelDir  string          `json:"model_dir"`
		To        string          `json:"to"`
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
	file := namedFile{args.Directory, args.Name, args.ModelDir}
	switch args.Action {
	case "list":
		listing, err := l.files(ctx, a, plugin.None{})
		if err != nil {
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
		return l.addFile(ctx, a, downloadForm{URL: args.URL, Directory: args.Directory, ModelDir: args.ModelDir, Name: args.Name, SHA256: args.SHA256})
	case "cancel":
		return l.cancelDownload(ctx, a, downloadID{args.ID})
	case "remove":
		return l.removeFile(ctx, a, file)
	case "rename":
		return l.renameFile(ctx, a, renameForm{file, args.NewName})
	case "move":
		return l.moveFile(ctx, a, agent.Move{Name: args.Name, From: args.ModelDir, To: args.To})
	case "checksum":
		return l.checksum(ctx, a, folderFile{args.Directory, args.ModelDir, args.Name})
	case "fleet":
		return l.fleet(ctx, a, plugin.None{})
	case "suggest_fleet":
		return l.suggestFleet(ctx, a, filePath{args.Path})
	case "set_fleet":
		var change fleetChange
		if err := plugin.Arguments(args.Entry, &change); err != nil {
			return nil, err
		}
		change.Entry, change.Version = args.Name, args.Version
		return l.setFleetModel(ctx, a, change)
	case "remove_fleet":
		return l.removeFleetModel(ctx, a, fleetRemoval{args.Name, args.Version})
	case "radiance_config":
		if args.Text == nil {
			return l.fleetConfig(ctx, a, plugin.None{})
		}
		return l.saveFleetConfig(ctx, a, fleetConfigChange{Version: args.Version, Text: *args.Text})
	}
	return nil, plugin.Choose([]string{"list", "download", "cancel", "remove", "rename", "move", "checksum", "fleet", "suggest_fleet", "set_fleet", "remove_fleet", "radiance_config"})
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

func (args recordArgs) ref() recordRef { return recordRef{collection{args.Kind}, args.ID} }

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
		return l.duplicates(ctx, a, collection{args.Kind})
	case "unreviewed":
		return unreviewed(ctx, l.Store, owner, args.Kind, a)
	case "export":
		// An MCP client receives this as a link it can open without signing in.
		return map[string]string{"archive": exportPath + args.Kind}, nil
	}
	if args.ID == "" {
		return entries(ctx, l.Store, owner, args.Kind, args.Query, "", a, 20)
	}
	record, err := l.item(ctx, a, args.ref())
	if err != nil {
		return nil, err
	}
	history, err := l.versions(ctx, a, historyQuery{recordRef: args.ref()})
	return map[string]any{"record": record, "history": history}, err
}

func (l library) edit(ctx context.Context, a store.Account, args recordArgs) (any, error) {
	switch args.Action {
	case "patch":
		return l.patch(ctx, a, args)
	case "merge":
		return l.merge(ctx, a, mergeForm{collection{args.Kind}, mergeEntry{ID: args.ID, Version: args.Version}, args.Sources})
	case "revert":
		return l.revert(ctx, a, revertForm{args.ref(), args.Version, args.From})
	case "restore_template":
		return l.restoreTemplate(ctx, a, restoreForm{ID: args.ID, Version: args.Version})
	case "normalise":
		return l.applyNormalise(ctx, a, plugin.None{})
	case "fill":
		return l.fill(ctx, a, loraID{args.ID})
	case "review":
		return l.markReviewed(ctx, a, args.ref())
	case "save", "delete":
		if args.ID == "" {
			return nil, plugin.ToolError{Message: "Name the record's ID"}
		}
		if args.Action == "delete" {
			return l.deleteItem(ctx, a, deletion{args.ref(), strconv.FormatInt(args.Version, 10)})
		}
		return l.saveItem(ctx, a, args.ref(), Entry{Name: args.Name, Description: args.Description,
			Data: args.Data, Uncensored: args.Uncensored, Version: args.Version})
	}
	return nil, plugin.ToolError{Message: "Unknown action " + args.Action + ": choose one the tool's action lists"}
}

// exportPath is where a collection's export is served, before its kind.
const exportPath = "/api/library/export/"

// patch merges changes into a record's data, as a JSON merge patch, and saves it at the version
// read, answering with the saved record and what changed.
func (l library) patch(ctx context.Context, a store.Account, args recordArgs) (any, error) {
	current, err := l.item(ctx, a, args.ref())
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
	saved, err := l.saveItem(ctx, a, args.ref(), Entry{Name: cmp.Or(args.Name, current.Name),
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
		return l.adapterInfo(ctx, a, loraQuery{ID: args.Name, Model: args.Model})
	}
	return nil, plugin.Choose([]string{"list", "info"})
}

// loraList is a model's LoRAs as the assistant chooses from them, without those no administrator
// has reviewed: each one's name and the start of its description; info reads the rest.
func (l library) loraList(ctx context.Context, a store.Account, model string) (any, error) {
	list, err := l.loras(ctx, a, modelQuery{model})
	if err != nil {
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
		var id string
		var metadata struct{ Studio struct{ Description string } }
		_, _ = json.Unmarshal(d["id"], &id), json.Unmarshal(d["metadata"], &metadata)
		if unreviewed[id] {
			continue
		}
		description := []rune(metadata.Studio.Description)
		if len(description) > 160 {
			description = append(description[:160], '…')
		}
		rec := k.Of(id)
		out = append(out, lora{
			Name:          id,
			Description:   string(description),
			Strength:      rec.Strength,
			StrengthRange: rec.StrengthRange,
			EditOnly:      rec.Role == RoleEdit,
		})
	}
	return out, nil
}

// ModelDefault is the default size and steps of a model Library defines, and its guidance, the
// larger of guidance_scale and true_cfg_scale; 0 where it sets none. Speed is the class it gives the
// model over its card's, empty to leave it.
type ModelDefault struct {
	Size     string
	Steps    int
	Guidance float64
	Speed    string
}

// ModelDefaults reads the defaults of every model Library defines.
func ModelDefaults(ctx context.Context, db *store.Store) (map[string]ModelDefault, error) {
	out := map[string]ModelDefault{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,coalesce(data->>'$.defaults.size',''),coalesce(data->>'$.defaults.num_inference_steps',0),
			max(coalesce(data->>'$.defaults.guidance_scale',0),coalesce(data->>'$.defaults.true_cfg_scale',0)),
			coalesce(data->>'$.speed','')
			FROM library_items WHERE owner_id=0 AND kind=?`, modelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var d ModelDefault
			if err := rows.Scan(&id, &d.Size, &d.Steps, &d.Guidance, &d.Speed); err != nil {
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
		return l.searchHub(ctx, a, hubQuery{args.Query, args.Kind})
	case "files":
		return l.hubRepoFiles(ctx, a, hubRepoQuery{args.Repo, args.Kind})
	default:
		return nil, plugin.Choose([]string{"search", "files"})
	}
}

func (l library) installTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Link     string `json:"link"`
		Kind     string `json:"kind"`
		ModelDir string `json:"model_dir"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return l.install(ctx, a, installForm{args.Link, args.Kind, args.ModelDir})
}
