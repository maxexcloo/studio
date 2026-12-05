package legacy

import (
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/library"
)

func profileEntries(filename string, raw []byte) (library.Entry, library.Entry, error) {
	var doc struct {
		Studio struct {
			ID, Name, Description, Kind string
			Uncensored                  bool
			Defaults                    struct {
				Width, Height, Count, Steps int
				Negative                    string
			}
		}
		Graph map[string]struct {
			ClassType string `json:"class_type"`
			Inputs    struct{ Model string }
		}
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return library.Entry{}, library.Entry{}, err
	}
	p := doc.Studio
	profile := library.Entry{Kind: "profiles", ID: legacyID(first(p.ID, strings.TrimSuffix(filename, ".json"))),
		Name: first(p.Name, p.ID, filename), Description: p.Description, Data: raw, Uncensored: p.Uncensored}
	var model library.Entry
	for _, id := range slices.Sorted(maps.Keys(doc.Graph)) {
		node := doc.Graph[id]
		if !strings.HasPrefix(node.ClassType, "Radiance") || node.Inputs.Model == "" || (p.Kind != "image" && p.Kind != "video") {
			continue
		}
		defaults := map[string]any{}
		if p.Defaults.Width > 0 && p.Defaults.Height > 0 {
			defaults["size"] = strconv.Itoa(p.Defaults.Width) + "x" + strconv.Itoa(p.Defaults.Height)
		}
		if p.Defaults.Steps > 0 {
			defaults["num_inference_steps"] = p.Defaults.Steps
		}
		if p.Defaults.Count > 0 && p.Kind == "image" {
			defaults["n"] = p.Defaults.Count
		}
		if p.Defaults.Negative != "" {
			defaults["negative_prompt"] = p.Defaults.Negative
		}
		data, _ := json.Marshal(map[string]any{"kind": p.Kind, "defaults": defaults, "legacyProfile": p.ID})
		model = library.Entry{Kind: "models", ID: node.Inputs.Model, Name: profile.Name, Description: profile.Description, Data: data, Uncensored: p.Uncensored}
		break
	}
	return profile, model, nil
}

func instructionEntries(source fs.FS) ([]library.Entry, error) {
	const root = "history/prompt-instructions"
	dirs, err := fs.ReadDir(source, root)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	type saved struct {
		Version int
		Text    string
	}
	baseline := struct{ Instructions map[string]saved }{Instructions: map[string]saved{}}
	if data, err := fs.ReadFile(source, root+"/defaults.json"); err == nil {
		if err := json.Unmarshal(data, &baseline); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	for _, dir := range dirs {
		if !dir.IsDir() || strings.HasPrefix(dir.Name(), ".") {
			continue
		}
		folder := path.Join(root, dir.Name())
		files, err := fs.ReadDir(source, folder)
		if err != nil {
			return nil, err
		}
		initial := baseline.Instructions[dir.Name()]
		latest := initial.Version
		for _, file := range files {
			n, err := strconv.Atoi(strings.TrimSuffix(file.Name(), ".json"))
			if !file.IsDir() && strings.HasSuffix(file.Name(), ".json") && err == nil && n > latest {
				latest = n
			}
		}
		if latest <= initial.Version {
			continue
		}
		raw, err := fs.ReadFile(source, path.Join(folder, strconv.Itoa(latest)+".json"))
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &initial); err != nil {
			return nil, err
		}
		baseline.Instructions[dir.Name()] = initial
	}
	var out []library.Entry
	for id, value := range baseline.Instructions {
		if value.Text == "" {
			continue
		}
		raw, _ := json.Marshal(map[string]string{"instruction": value.Text})
		out = append(out, library.Entry{Kind: "templates", ID: legacyID("instruction:" + id), Name: id, Data: raw, Uncensored: true})
	}
	return out, nil
}
