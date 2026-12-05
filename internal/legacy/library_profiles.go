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

type profileDefaults struct {
	Width, Height, Count, Steps int
	Negative                    string
}

type profileNode struct {
	ClassType string `json:"class_type"`
	Inputs    struct{ Model string }
}

type profileGraph map[string]profileNode

// profileEntries maps a legacy profile, and the Radiance model its graph runs, to Library entries.
// A graph sits in "graph", beside "studio" as top-level nodes, or in each backend block of a
// combined profile.
func profileEntries(filename string, raw []byte) (library.Entry, library.Entry, error) {
	var doc struct {
		Studio struct {
			ID, Name, Description, Kind, Family string
			Uncensored                          bool
			Defaults                            profileDefaults
			Backends                            map[string]struct {
				Defaults profileDefaults
				Graph    profileGraph
			}
		}
		Graph profileGraph
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return library.Entry{}, library.Entry{}, err
	}
	p := doc.Studio
	profile := library.Entry{Kind: "profiles", ID: legacyID(first(p.ID, strings.TrimSuffix(filename, ".json"))),
		Name: first(p.Name, p.ID, filename), Description: p.Description, Data: raw, Uncensored: p.Uncensored}
	type candidate struct {
		defaults profileDefaults
		graph    profileGraph
	}
	var candidates []candidate
	for _, id := range slices.Sorted(maps.Keys(p.Backends)) {
		block := p.Backends[id]
		if block.Defaults == (profileDefaults{}) {
			block.Defaults = p.Defaults
		}
		candidates = append(candidates, candidate{block.Defaults, block.Graph})
	}
	if len(candidates) == 0 && doc.Graph == nil {
		var nodes map[string]json.RawMessage
		if err := json.Unmarshal(raw, &nodes); err != nil {
			return library.Entry{}, library.Entry{}, err
		}
		delete(nodes, "studio")
		delete(nodes, "metadata")
		doc.Graph = profileGraph{}
		for id, node := range nodes {
			var n profileNode
			if json.Unmarshal(node, &n) == nil {
				doc.Graph[id] = n
			}
		}
	}
	if len(candidates) == 0 {
		candidates = append(candidates, candidate{p.Defaults, doc.Graph})
	}
	if p.Kind != "image" && p.Kind != "video" {
		return profile, library.Entry{}, nil
	}
	for _, c := range candidates {
		for _, id := range slices.Sorted(maps.Keys(c.graph)) {
			node := c.graph[id]
			if !strings.HasPrefix(node.ClassType, "Radiance") || node.Inputs.Model == "" {
				continue
			}
			defaults := map[string]any{}
			if c.defaults.Width > 0 && c.defaults.Height > 0 {
				defaults["size"] = strconv.Itoa(c.defaults.Width) + "x" + strconv.Itoa(c.defaults.Height)
			}
			if c.defaults.Steps > 0 {
				defaults["num_inference_steps"] = c.defaults.Steps
			}
			if c.defaults.Count > 0 && p.Kind == "image" {
				defaults["n"] = c.defaults.Count
			}
			if c.defaults.Negative != "" {
				defaults["negative_prompt"] = c.defaults.Negative
			}
			data := map[string]any{"kind": p.Kind, "defaults": defaults, "legacyProfile": p.ID}
			if p.Family != "" {
				data["family"] = p.Family
			}
			body, _ := json.Marshal(data)
			return profile, library.Entry{Kind: "models", ID: node.Inputs.Model, Name: profile.Name, Description: profile.Description,
				Data: body, Uncensored: p.Uncensored}, nil
		}
	}
	return profile, library.Entry{}, nil
}

func instructionEntries(source fs.FS) ([]library.Entry, error) {
	const root = "history/prompt-instructions"
	dirs, err := fs.ReadDir(source, root)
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
