package files

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/fleet"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Tools install, find and manage files. Model and LoRA files are managed only where Studio runs beside
// Radiance's files.
func (s *Service) Tools() map[string]plugin.Tool {
	if s.Agent == nil {
		return nil
	}
	tools := map[string]plugin.Tool{}
	tools["install"] = plugin.Tool{Title: "Install", Admin: true, Mutates: true, Asks: asksInstall, Call: s.installTool, InputSchema: plugin.Schema(`
"link":{"type":"string","description":"An HTTPS link: a Civitai model page or download link, or a file's, such as on Hugging Face."},
"kind":{"enum":["lora","model"],"description":"Whether it is a LoRA or a model; not needed for a Civitai link."},
"model_dir":{"type":"string","description":"A model's folder, one of library_files list's modelDirs; the first when left out."}`, `"link"`),
		Description: "Install a model or LoRA from its link, as Library's New does: Studio downloads it and records it Not Reviewed; a LoRA is filled in from its file, and a model joins Radiance if Radiance can serve it. Only when the user asks; Activity follows the download, so never poll."}
	tools["hugging_face"] = plugin.Tool{Title: "Hugging Face", Admin: true, Call: s.hubTool, InputSchema: plugin.Schema(`
"action":{"enum":["search","files"],"description":"search finds repositories, most downloaded first; files lists a repository's files Radiance can load, with their sizes and links."},
"query":{"type":"string","description":"search: what to look for."},
"kind":{"enum":["lora","model"],"description":"search: LoRAs only, or anything; files: model gives each file the cards it needs."},
"repo":{"type":"string","description":"files: the repository, as owner/name."}`, `"action"`),
		Description: "Search Hugging Face for a model or LoRA, then list a repository's files, as Library's New does; install one by its link with install."}
	tools["library_files"] = plugin.Tool{Title: "Library Files", Admin: true, Mutates: true, Destructive: true, MCPOnly: true, Call: s.tool,
		InputSchema: plugin.Schema(core.ReadAction(`"list","download","cancel","remove","rename","move","checksum","fleet","suggest_fleet","set_fleet","remove_fleet","radiance_config"`, "list downloads and disk space, with the files a query matches; download installs a model or LoRA file from a link; cancel stops a download or move; remove deletes a file for good; rename renames one; move takes a model file to another models folder, its fleet entry with it; checksum reads its SHA-256; fleet reads Radiance's fleet file; suggest_fleet works out an entry for a file in the models folder, by its path, from its size and the cards; set_fleet adds or edits one entry; remove_fleet removes one; radiance_config reads the full radiance.yaml text, or validates, writes and reloads it when text and version are given.")+`,
`+core.QueryField+`,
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
	return tools
}

// asksInstall holds every install in Chat until the administrator allows it, since what Chat reads for
// them could ask for one.
func asksInstall(json.RawMessage) bool { return true }

func (s *Service) tool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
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
		listing, err := s.List(ctx, a, plugin.None{})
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
		return s.Add(ctx, a, downloadForm{URL: args.URL, Directory: args.Directory, ModelDir: args.ModelDir, Name: args.Name, SHA256: args.SHA256})
	case "cancel":
		return s.Cancel(ctx, a, downloadID{args.ID})
	case "remove":
		return s.Remove(ctx, a, file)
	case "rename":
		return s.Rename(ctx, a, renameForm{file, args.NewName})
	case "move":
		return s.Move(ctx, a, agent.Move{Name: args.Name, From: args.ModelDir, To: args.To})
	case "checksum":
		return s.Checksum(ctx, a, FolderFile{args.Directory, args.ModelDir, args.Name})
	case "fleet":
		return s.fleet.List(ctx, a, plugin.None{})
	case "suggest_fleet":
		return s.fleet.Suggest(ctx, a, fleet.FilePath{Path: args.Path})
	case "set_fleet":
		var change fleet.FleetChange
		if err := plugin.Arguments(args.Entry, &change); err != nil {
			return nil, err
		}
		change.Entry, change.Version = args.Name, args.Version
		return s.fleet.SetModel(ctx, a, change)
	case "remove_fleet":
		return s.fleet.RemoveModel(ctx, a, fleet.FleetRemoval{Name: args.Name, Version: args.Version})
	case "radiance_config":
		if args.Text == nil {
			return s.fleet.Config(ctx, a, plugin.None{})
		}
		return s.fleet.SaveConfig(ctx, a, fleet.FleetConfigChange{Version: args.Version, Text: *args.Text})
	}
	return nil, plugin.Choose([]string{"list", "download", "cancel", "remove", "rename", "move", "checksum", "fleet", "suggest_fleet", "set_fleet", "remove_fleet", "radiance_config"})
}

func (s *Service) hubTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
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
		return s.SearchHub(ctx, a, hubQuery{args.Query, args.Kind})
	case "files":
		return s.HubFiles(ctx, a, hubRepoQuery{args.Repo, args.Kind})
	default:
		return nil, plugin.Choose([]string{"search", "files"})
	}
}

func (s *Service) installTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Link     string `json:"link"`
		Kind     string `json:"kind"`
		ModelDir string `json:"model_dir"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	return s.Install(ctx, a, installForm{args.Link, args.Kind, args.ModelDir})
}
