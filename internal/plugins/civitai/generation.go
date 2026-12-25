package civitai

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
)

// generation is how an image or video was made, as Civitai lists it. Each tool that posts there
// writes its own names and mixes numbers with text, so values are read loosely and shown as text.
type generation struct {
	Prompt    string     `json:"prompt,omitempty"`
	Negative  string     `json:"negative,omitempty"`
	Tool      string     `json:"tool,omitempty"`
	Model     string     `json:"model,omitempty"`
	Sampler   string     `json:"sampler,omitempty"`
	Scheduler string     `json:"scheduler,omitempty"`
	Steps     string     `json:"steps,omitempty"`
	Guidance  string     `json:"guidance,omitempty"`
	Seed      string     `json:"seed,omitempty"`
	Resources []resource `json:"resources,omitempty"`
	// Settings are the others its tool wrote, A–Z, such as Clip Skip or VAE.
	Settings []setting `json:"settings,omitempty"`
}

type setting struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// resource is a model or LoRA an item was made with: by its Civitai version where the post names
// it, else by the file hash or name its tool wrote.
type resource struct {
	VersionID int64   `json:"versionId,omitempty"`
	Hash      string  `json:"hash,omitempty"`
	Name      string  `json:"name,omitempty"`
	Type      string  `json:"type,omitempty"`
	Weight    float64 `json:"weight,omitempty"`
	// Version and BaseModel come with the name Civitai gives an import's.
	Version   string `json:"version,omitempty"`
	BaseModel string `json:"baseModel,omitempty"`
}

// loose reads a JSON text or number as text, and anything else as nothing.
func loose(raw json.RawMessage) string {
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

// clipSeconds reads a video's length from its settings: its duration, else its frames over its rate.
func clipSeconds(kind string, raw json.RawMessage) float64 {
	if kind != "video" {
		return 0
	}
	var meta map[string]json.RawMessage
	_ = json.Unmarshal(metaOf(raw), &meta)
	number := func(names ...string) float64 {
		for _, name := range names {
			if n, err := strconv.ParseFloat(loose(meta[name]), 64); err == nil && n > 0 {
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

// readGeneration reads an item's settings and the versions its post names; nil when it has neither.
func readGeneration(raw json.RawMessage, versions []int64) *generation {
	var meta map[string]json.RawMessage
	_ = json.Unmarshal(metaOf(raw), &meta)
	g := generation{
		Prompt: loose(meta["prompt"]), Negative: loose(meta["negativePrompt"]), Model: cmp.Or(loose(meta["Model"]), loose(meta["model"])),
		Sampler: loose(meta["sampler"]), Scheduler: loose(meta["scheduler"]), Steps: loose(meta["steps"]),
		Guidance: loose(meta["cfgScale"]), Seed: loose(meta["seed"]), Tool: loose(meta["engine"]),
	}
	if g.Scheduler == "" {
		g.Scheduler = loose(meta["Schedule type"])
	}
	if distilled := cmp.Or(loose(meta["Distilled CFG Scale"]), loose(meta["guidance"])); distilled != "" && (g.Guidance == "" || g.Guidance == "1") {
		g.Guidance = distilled
	}
	var comfyMeta *media.AIMetadata
	if len(meta["comfy"]) > 0 {
		g.Tool = "ComfyUI"
		graph := loose(meta["comfy"])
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
	seen := map[int64]bool{}
	var named []struct {
		Type    string          `json:"type"`
		Weight  json.RawMessage `json:"weight"`
		Version int64           `json:"modelVersionId"`
	}
	_ = json.Unmarshal(meta["civitaiResources"], &named)
	for _, r := range named {
		if r.Version > 0 && !seen[r.Version] {
			seen[r.Version] = true
			weight, _ := strconv.ParseFloat(loose(r.Weight), 64)
			g.Resources = append(g.Resources, resource{VersionID: r.Version, Type: r.Type, Weight: weight})
		}
	}
	for _, id := range versions {
		if id > 0 && !seen[id] {
			seen[id] = true
			g.Resources = append(g.Resources, resource{VersionID: id})
		}
	}
	// Beside versions these are the same files by another name.
	if len(g.Resources) == 0 {
		g.Resources = unnumbered(meta, g.Prompt)
	}
	if len(g.Resources) == 0 && comfyMeta != nil {
		for _, r := range comfyMeta.Resources {
			g.Resources = append(g.Resources, resource{Name: r.Name, Type: r.Type, Weight: r.Weight, Hash: r.Hash})
		}
	}
	g.Settings = otherSettings(meta)
	if g.Prompt == "" && g.Negative == "" && g.Model == "" && g.Steps == "" && g.Seed == "" && g.Tool == "" &&
		len(g.Resources) == 0 && len(g.Settings) == 0 {
		return nil
	}
	return &g
}

// unnumbered reads the models and LoRAs a tool names without their Civitai versions: its list, its
// numbered LoRA settings, else those its prompt calls.
func unnumbered(meta map[string]json.RawMessage, prompt string) []resource {
	var out []resource
	var files []struct {
		Type   string          `json:"type"`
		Name   string          `json:"name"`
		Hash   string          `json:"hash"`
		Weight json.RawMessage `json:"weight"`
	}
	_ = json.Unmarshal(meta["resources"], &files)
	for _, r := range files {
		if r.Name != "" || r.Hash != "" {
			weight, _ := strconv.ParseFloat(loose(r.Weight), 64)
			out = append(out, resource{Hash: r.Hash, Name: r.Name, Type: r.Type, Weight: weight})
		}
	}
	if len(out) > 0 {
		return out
	}
	for i := range 20 {
		key := "Lora_" + strconv.Itoa(i) + " "
		if name := loose(meta[key+"Model name"]); name != "" {
			weight, _ := strconv.ParseFloat(loose(meta[key+"Strength model"]), 64)
			out = append(out, resource{Hash: loose(meta[key+"Model hash"]), Name: name, Type: "lora", Weight: weight})
		}
	}
	if len(out) > 0 {
		return out
	}
	for _, r := range media.PromptLoras(prompt) {
		out = append(out, resource{Name: r.Name, Type: r.Type, Weight: r.Weight})
	}
	var hashes map[string]string
	if json.Unmarshal(meta["hashes"], &hashes) == nil && len(hashes) > 0 {
		for _, key := range slices.Sorted(maps.Keys(hashes)) {
			hash := strings.TrimSpace(hashes[key])
			if hash == "" {
				continue
			}
			kind, name, hasPrefix := strings.Cut(key, ":")
			if !hasPrefix {
				if key == "model" {
					out = append(out, resource{Hash: hash, Type: "model"})
				}
				continue
			}
			kind, name = strings.ToLower(strings.TrimSpace(kind)), strings.TrimSpace(name)
			if kind != "lora" && kind != "lyco" && kind != "embed" {
				continue
			}
			if kind == "lyco" {
				kind = "lora"
			}
			idx := slices.IndexFunc(out, func(r resource) bool { return strings.EqualFold(r.Name, name) })
			if idx >= 0 {
				if out[idx].Hash == "" {
					out[idx].Hash = hash
				}
			} else {
				out = append(out, resource{Name: name, Hash: hash, Type: kind})
			}
		}
	}
	return out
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
		if value := loose(meta[key]); value != "" && len(value) <= 80 && (found[name] == "" || value < found[name]) {
			found[name] = value
		}
	}
	var out []setting
	for _, name := range slices.Sorted(maps.Keys(found)) {
		out = append(out, setting{Name: name, Value: found[name]})
	}
	return out
}
