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

// profileEntries maps a legacy profile, and the Radiance model its graph runs, to Library entries.
// A graph sits in "graph", beside "studio" as top-level nodes, or in each backend block of a
// combined profile. Graphs stay raw: Studio reads only a Radiance node's model.
func profileEntries(filename string, raw []byte) (library.Entry, library.Entry, error) {
	var doc struct {
		Studio struct {
			ID, Name, Description, Kind, Family string
			Uncensored                          bool
			Defaults                            json.RawMessage
			Backends                            map[string]struct{ Defaults, Graph json.RawMessage }
		}
		Graph json.RawMessage
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return library.Entry{}, library.Entry{}, err
	}
	p := doc.Studio
	profile := library.Entry{Kind: "profiles", ID: legacyID(first(p.ID, strings.TrimSuffix(filename, ".json"))),
		Name: first(p.Name, p.ID, filename), Description: p.Description, Data: raw, Uncensored: p.Uncensored}
	if p.Kind != "image" && p.Kind != "video" {
		return profile, library.Entry{}, nil
	}
	shared := defaultsOf(p.Defaults)
	type candidate struct {
		defaults profileDefaults
		graph    json.RawMessage
	}
	var candidates []candidate
	for _, id := range slices.Sorted(maps.Keys(p.Backends)) {
		block := p.Backends[id]
		defaults := defaultsOf(block.Defaults)
		if defaults == (profileDefaults{}) {
			defaults = shared
		}
		candidates = append(candidates, candidate{defaults, block.Graph})
	}
	if len(candidates) == 0 {
		graph := doc.Graph
		if graph == nil {
			graph = raw
		}
		candidates = append(candidates, candidate{shared, graph})
	}
	for _, c := range candidates {
		model := radianceModel(c.graph)
		if model == "" {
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
		return profile, library.Entry{Kind: "models", ID: model, Name: profile.Name, Description: profile.Description,
			Data: body, Uncensored: p.Uncensored}, nil
	}
	return profile, library.Entry{}, nil
}

// defaultsOf reads what it can of a profile's defaults; a value of another type stays unset.
func defaultsOf(raw json.RawMessage) profileDefaults {
	var d profileDefaults
	_ = json.Unmarshal(raw, &d)
	return d
}

// radianceModel names the model a graph's first Radiance node loads. Any other node or shape, and
// a model input that links to another node rather than naming a model, is passed over.
func radianceModel(graph json.RawMessage) string {
	var nodes map[string]json.RawMessage
	if json.Unmarshal(graph, &nodes) != nil {
		return ""
	}
	for _, id := range slices.Sorted(maps.Keys(nodes)) {
		var node struct {
			ClassType string `json:"class_type"`
			Inputs    map[string]json.RawMessage
		}
		var model string
		if json.Unmarshal(nodes[id], &node) == nil && strings.HasPrefix(node.ClassType, "Radiance") &&
			json.Unmarshal(node.Inputs["model"], &model) == nil && model != "" {
			return model
		}
	}
	return ""
}

func (i *importer) instructionEntries(source fs.FS) ([]library.Entry, error) {
	const root, kind, prefix = "history/prompt-instructions", "templates", "legacy:instruction:"
	dirs, err := fs.ReadDir(source, root)
	if err != nil {
		return nil, i.read(err, kind, prefix)
	}
	type saved struct {
		Version int
		Text    string
	}
	baseline := struct{ Instructions map[string]saved }{Instructions: map[string]saved{}}
	if data, err := fs.ReadFile(source, root+"/defaults.json"); err == nil {
		if json.Unmarshal(data, &baseline) != nil || baseline.Instructions == nil {
			i.unreadable("file: "+root+"/defaults.json", kind, prefix)
			return nil, nil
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
		if json.Unmarshal(raw, &initial) != nil {
			i.unreadable("record: instructions", kind, legacyID("instruction:"+dir.Name()))
			delete(baseline.Instructions, dir.Name())
			continue
		}
		baseline.Instructions[dir.Name()] = initial
	}
	var out []library.Entry
	for id, value := range baseline.Instructions {
		if value.Text == "" {
			continue
		}
		out = append(out, instructionEntry(id, value.Text))
	}
	return out, nil
}

func instructionEntry(id, text string) library.Entry {
	raw, _ := json.Marshal(map[string]string{"instruction": text})
	return library.Entry{Kind: "templates", ID: legacyID("instruction:" + id), Name: id, Data: raw, Uncensored: true}
}
