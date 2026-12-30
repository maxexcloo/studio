// Package provenance reads how an image or video on Civitai was made: the settings its post lists, whatever
// tool wrote them, and what its own file adds. It asks nothing of Civitai or the store.
package provenance

import (
	"cmp"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
)

// Generation is how an image or video was made, as Civitai lists it. Each tool that posts there
// writes its own names and mixes numbers with text, so values are read loosely and shown as text.
type Generation struct {
	Prompt    string     `json:"prompt,omitempty"`
	Negative  string     `json:"negative,omitempty"`
	Tool      string     `json:"tool,omitempty"`
	Model     string     `json:"model,omitempty"`
	Sampler   string     `json:"sampler,omitempty"`
	Scheduler string     `json:"scheduler,omitempty"`
	Steps     string     `json:"steps,omitempty"`
	Guidance  string     `json:"guidance,omitempty"`
	Seed      string     `json:"seed,omitempty"`
	Resources []Resource `json:"resources,omitempty"`
	// Settings are the others its tool wrote, A–Z, such as Clip Skip or VAE.
	Settings []setting `json:"settings,omitempty"`
}

type setting struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Resource is a model or LoRA an item was made with: by its Civitai version where the post names
// it, else by the file hash or name its tool wrote.
type Resource struct {
	VersionID int64   `json:"versionId,omitempty"`
	Hash      string  `json:"hash,omitempty"`
	Name      string  `json:"name,omitempty"`
	Type      string  `json:"type,omitempty"`
	Weight    float64 `json:"weight,omitempty"`
	// ModelID, Version and BaseModel come with the name Civitai gives it.
	ModelID   int64  `json:"modelId,omitempty"`
	Version   string `json:"version,omitempty"`
	BaseModel string `json:"baseModel,omitempty"`
}

// Loose reads a JSON text or number as text, and anything else as nothing.
func Loose(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return strings.TrimSpace(text)
	}
	var number json.Number
	if json.Unmarshal(raw, &number) == nil {
		return number.String()
	}
	return ""
}

// Seconds reads a video's length from its settings: its duration, else its frames over its rate.
func Seconds(kind string, raw json.RawMessage) float64 {
	if kind != "video" {
		return 0
	}
	var meta map[string]json.RawMessage
	_ = json.Unmarshal(metaOf(raw), &meta)
	number := func(names ...string) float64 {
		for _, name := range names {
			if n, err := strconv.ParseFloat(Loose(meta[name]), 64); err == nil && n > 0 {
				return n
			}
		}
		return 0
	}
	seconds := number("duration")
	if fps := number("fps", "frameRate"); seconds == 0 && fps > 0 {
		seconds = number("frames", "frameCount") / fps
	}
	// Longer than Civitai hosts is a setting read wrongly.
	if seconds > 600 {
		return 0
	}
	return seconds
}

// Read reads an item's settings and the versions its post names; nil when it has neither.
func Read(raw json.RawMessage, versions []int64) *Generation {
	var meta map[string]json.RawMessage
	_ = json.Unmarshal(metaOf(raw), &meta)
	g := Generation{
		Prompt: Loose(meta["prompt"]), Negative: Loose(meta["negativePrompt"]), Model: cmp.Or(Loose(meta["Model"]), Loose(meta["model"])),
		Sampler: Loose(meta["sampler"]), Scheduler: Loose(meta["scheduler"]), Steps: Loose(meta["steps"]),
		Guidance: Loose(meta["cfgScale"]), Seed: Loose(meta["seed"]), Tool: Loose(meta["engine"]),
	}
	if g.Scheduler == "" {
		g.Scheduler = Loose(meta["Schedule type"])
	}
	if distilled := cmp.Or(Loose(meta["Distilled CFG Scale"]), Loose(meta["guidance"])); distilled != "" && (g.Guidance == "" || g.Guidance == "1") {
		g.Guidance = distilled
	}
	var comfyMeta *media.AIMetadata
	if len(meta["comfy"]) > 0 {
		g.Tool = "ComfyUI"
		graph := Loose(meta["comfy"])
		if graph == "" {
			graph = string(meta["comfy"])
		}
		if parsed, ok := media.ReadComfy(graph); ok {
			comfyMeta = &parsed
			g.Prompt = cmp.Or(g.Prompt, parsed.Prompt)
			g.Negative = cmp.Or(g.Negative, parsed.Negative)
			g.Model = cmp.Or(g.Model, parsed.Model)
			g.Sampler = cmp.Or(g.Sampler, parsed.Sampler)
			g.Scheduler = cmp.Or(g.Scheduler, parsed.Scheduler)
			g.Steps = cmp.Or(g.Steps, parsed.Steps)
			g.Guidance = cmp.Or(g.Guidance, parsed.Guidance)
			g.Seed = cmp.Or(g.Seed, parsed.Seed)
		}
	}
	posted, files := versionsIn(meta, versions), filesIn(meta, g.Prompt)
	if comfyMeta != nil {
		files = append(files, asResources(comfyMeta.Resources)...)
	}
	if g.Model != "" {
		files = append(files, Resource{Hash: Loose(meta["Model hash"]), Name: g.Model, Type: "model"})
	}
	g.Resources = Merged(append(posted, Merged(paired(posted, files))...))
	g.Settings = otherSettings(meta)
	if g.Empty() {
		return nil
	}
	return &g
}

func (g *Generation) Empty() bool {
	return g.Prompt == "" && g.Negative == "" && g.Model == "" && g.Steps == "" && g.Seed == "" && g.Tool == "" &&
		len(g.Resources) == 0 && len(g.Settings) == 0
}

// AddFile adds what an image's own file says to what its post does, which comes first.
func (g *Generation) AddFile(file media.AIMetadata) {
	g.Prompt, g.Negative, g.Tool = cmp.Or(g.Prompt, file.Prompt), cmp.Or(g.Negative, file.Negative), cmp.Or(g.Tool, file.Tool)
	g.Model, g.Seed, g.Steps = cmp.Or(g.Model, file.Model), cmp.Or(g.Seed, file.Seed), cmp.Or(g.Steps, file.Steps)
	g.Sampler, g.Scheduler, g.Guidance = cmp.Or(g.Sampler, file.Sampler), cmp.Or(g.Scheduler, file.Scheduler), cmp.Or(g.Guidance, file.Guidance)
	files := asResources(file.Resources)
	if file.Model != "" {
		files = append(files, Resource{Name: file.Model, Type: "model"})
	}
	g.Resources = Merged(append(slices.Clone(g.Resources), paired(g.Resources, files)...))
}

// versionsIn reads the models and LoRAs a post names by their Civitai versions, with the strengths
// its settings give them.
func versionsIn(meta map[string]json.RawMessage, versions []int64) []Resource {
	var named []struct {
		Type    string          `json:"type"`
		Weight  json.RawMessage `json:"weight"`
		Version int64           `json:"modelVersionId"`
	}
	_ = json.Unmarshal(meta["civitaiResources"], &named)
	var out []Resource
	for _, r := range named {
		if r.Version > 0 {
			out = append(out, Resource{VersionID: r.Version, Type: r.Type, Weight: number(r.Weight)})
		}
	}
	for _, id := range versions {
		if id > 0 {
			out = append(out, Resource{VersionID: id})
		}
	}
	return Merged(out)
}

// fileLists are the settings that list files by name alone, and what each holds.
var fileLists = []struct{ key, kind string }{
	{"models", "model"}, {"vaes", "vae"}, {"upscalers", "upscaler"}, {"controlNets", "controlnet"},
}

// filesIn reads the models and LoRAs a tool names by their files, everywhere one writes them: its
// lists, its numbered LoRA settings, its prompt and its hashes. One file may come up several times.
func filesIn(meta map[string]json.RawMessage, prompt string) []Resource {
	var out []Resource
	for _, key := range []string{"resources", "additionalResources"} {
		var files []struct {
			Type     string          `json:"type"`
			Name     string          `json:"name"`
			Hash     string          `json:"hash"`
			Weight   json.RawMessage `json:"weight"`
			Strength json.RawMessage `json:"strength"`
		}
		_ = json.Unmarshal(meta[key], &files)
		for _, r := range files {
			out = append(out, Resource{Hash: r.Hash, Name: r.Name, Type: r.Type, Weight: cmp.Or(number(r.Weight), number(r.Strength))})
		}
	}
	for i := range 20 {
		key := "Lora_" + strconv.Itoa(i) + " "
		out = append(out, Resource{Hash: Loose(meta[key+"Model hash"]), Name: Loose(meta[key+"Model name"]), Type: "lora",
			Weight: number(meta[key+"Strength model"])})
	}
	out = append(out, asResources(media.PromptLoras(prompt))...)
	var hashes map[string]string
	_ = json.Unmarshal(meta["hashes"], &hashes)
	for _, key := range slices.Sorted(maps.Keys(hashes)) {
		if hashes[key] == "" {
			continue
		}
		kind, name, _ := strings.Cut(key, ":")
		switch kind = strings.ToLower(strings.TrimSpace(kind)); kind {
		case "lyco":
			kind = "lora"
		case "vae":
			name = cmp.Or(name, Loose(meta["VAE"]))
		case "lora", "embed", "model":
		default:
			continue
		}
		out = append(out, Resource{Hash: hashes[key], Name: name, Type: kind})
	}
	for _, list := range fileLists {
		var names []json.RawMessage
		_ = json.Unmarshal(meta[list.key], &names)
		for _, name := range names {
			out = append(out, Resource{Name: Loose(name), Type: list.kind})
		}
	}
	for i := range out {
		if found := civitaiURN.FindStringSubmatch(out[i].Name); found != nil {
			out[i].VersionID, _ = strconv.ParseInt(found[1], 10, 64)
			out[i].Name = ""
		}
	}
	return slices.DeleteFunc(out, func(r Resource) bool { return r.Name == "" && r.Hash == "" && r.VersionID == 0 })
}

// civitaiURN is how Civitai's own generator names a file: urn:air:sdxl:lora:civitai:7@70.
var civitaiURN = regexp.MustCompile(`^urn:air:.*:civitai:\d+@(\d+)$`)

func number(raw json.RawMessage) float64 {
	n, _ := strconv.ParseFloat(Loose(raw), 64)
	return n
}

func asResources(list []media.AIResource) []Resource {
	out := make([]Resource, len(list))
	for i, r := range list {
		out[i] = Resource{Hash: r.Hash, Name: r.Name, Type: r.Type, Weight: r.Weight}
	}
	return out
}

// paired gives files the versions a post names them by where nothing else tells they are the same:
// as many LoRAs, none with a hash, at the same strengths in the same order.
func paired(posted, files []Resource) []Resource {
	var versions []Resource
	for _, r := range posted {
		if IsLora(r.Type) {
			versions = append(versions, r)
		}
	}
	out := Merged(files)
	var loras []int
	for i, r := range out {
		if IsLora(r.Type) {
			if len(loras) == len(versions) || r.Hash != "" || r.VersionID > 0 || r.Weight == 0 || r.Weight != versions[len(loras)].Weight {
				return out
			}
			loras = append(loras, i)
		}
	}
	if len(loras) == len(versions) {
		for i, at := range loras {
			out[at].VersionID = versions[i].VersionID
		}
	}
	return out
}

// Merged folds a file named twice into one, by its version, hash or name, keeping what each says of
// it: models first, then LoRAs, then the rest.
func Merged(list []Resource) []Resource {
	var out []Resource
	for _, r := range list {
		r.Name = media.FileTitle(r.Name)
		i := slices.IndexFunc(out, func(o Resource) bool { return sameFile(o, r) })
		if i < 0 {
			out = append(out, r)
			continue
		}
		o := &out[i]
		o.VersionID, o.Hash, o.Name = cmp.Or(o.VersionID, r.VersionID), cmp.Or(o.Hash, r.Hash), cmp.Or(o.Name, r.Name)
		o.Type, o.Weight = cmp.Or(o.Type, r.Type), cmp.Or(o.Weight, r.Weight)
		o.ModelID = cmp.Or(o.ModelID, r.ModelID)
		o.Version, o.BaseModel = cmp.Or(o.Version, r.Version), cmp.Or(o.BaseModel, r.BaseModel)
	}
	rank := func(r Resource) int {
		switch {
		case IsCheckpoint(r.Type):
			return 0
		case IsLora(r.Type):
			return 1
		}
		return 2
	}
	slices.SortStableFunc(out, func(a, b Resource) int { return cmp.Compare(rank(a), rank(b)) })
	return out
}

func sameFile(a, b Resource) bool {
	if a.VersionID > 0 && b.VersionID > 0 {
		return a.VersionID == b.VersionID
	}
	// Tools cut a hash to its first characters.
	if short, long := strings.ToLower(a.Hash), strings.ToLower(b.Hash); FileHash.MatchString(short) && FileHash.MatchString(long) &&
		(strings.HasPrefix(long, short) || strings.HasPrefix(short, long)) {
		return true
	}
	return a.Name != "" && strings.EqualFold(a.Name, b.Name) && (a.Type == "" || b.Type == "" || IsCheckpoint(a.Type) == IsCheckpoint(b.Type))
}

func IsCheckpoint(modelType string) bool {
	return strings.EqualFold(modelType, "checkpoint") || strings.EqualFold(modelType, "model")
}

// otherNames are the settings worth showing beyond those a generation has places for, by the names
// tools write them under.
var otherNames = map[string]string{
	"Clip skip": "Clip Skip", "clipSkip": "Clip Skip", "Denoising strength": "Denoise", "denoise": "Denoise",
	"Distilled CFG Scale": "Distilled Guidance", "Hires steps": "Hi-Res Steps", "Hires upscale": "Hi-Res Scale",
	"Hires upscaler": "Hi-Res Upscaler", "Shift": "Shift", "shift": "Shift", "Size": "Generated At",
	"VAE": "VAE", "Version": "Tool Version", "workflow": "Workflow", "process": "Workflow",
	"aspectRatio": "Aspect", "fps": "Frame Rate", "frameRate": "Frame Rate", "mode": "Mode",
}

func otherSettings(meta map[string]json.RawMessage) []setting {
	found := map[string]string{}
	for key, name := range otherNames {
		// Longer is a graph or a note, not a setting.
		if value := Loose(meta[key]); value != "" && len(value) <= 80 && (found[name] == "" || value < found[name]) {
			found[name] = value
		}
	}
	var out []setting
	for _, name := range slices.Sorted(maps.Keys(found)) {
		out = append(out, setting{Name: name, Value: found[name]})
	}
	return out
}

// metaOf is the settings Civitai lists for an item, which it nests one level deeper for one item.
func metaOf(raw json.RawMessage) json.RawMessage {
	var nested struct {
		Meta json.RawMessage `json:"meta"`
	}
	if json.Unmarshal(raw, &nested) == nil && len(nested.Meta) > 0 && nested.Meta[0] == '{' {
		return nested.Meta
	}
	return raw
}

func IsLora(modelType string) bool {
	return strings.EqualFold(modelType, "lora") || strings.EqualFold(modelType, "locon") || strings.EqualFold(modelType, "dora")
}

// FileHash is a file's hash as tools write it into an image: the first ten characters or more.
var FileHash = regexp.MustCompile(`^[0-9a-fA-F]{8,64}$`)
