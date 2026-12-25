package media

import (
	"bufio"
	"bytes"
	"cmp"
	"compress/zlib"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store"
)

// AIMetadata is what an image says about the tool that made it: Automatic1111 (and Forge) write a
// PNG text chunk `parameters`; ComfyUI writes its API graph as `prompt` and its editor graph as
// `workflow`.
type AIMetadata struct {
	Tool      string `json:"tool"`
	Prompt    string `json:"prompt,omitempty"`
	Negative  string `json:"negative,omitempty"`
	Model     string `json:"model,omitempty"`
	Seed      string `json:"seed,omitempty"`
	Sampler   string `json:"sampler,omitempty"`
	Scheduler string `json:"scheduler,omitempty"`
	Steps     string `json:"steps,omitempty"`
	Guidance  string `json:"guidance,omitempty"`
	// Resources are the LoRAs it names, A–Z.
	Resources []AIResource `json:"resources,omitempty"`
}

// AIResource is a model or LoRA a file names, by its file's name.
type AIResource struct {
	Name   string  `json:"name"`
	Type   string  `json:"type"`
	Weight float64 `json:"weight,omitempty"`
}

// promptLora is how Automatic1111's prompts call a LoRA: <lora:name:0.8>.
var promptLora = regexp.MustCompile(`<(?:lora|lyco):([^:<>]+)(?::(-?[0-9.]+))?[^<>]*>`)

// PromptLoras reads the LoRAs a prompt calls, each once, A–Z.
func PromptLoras(prompt string) []AIResource {
	var out []AIResource
	for _, found := range promptLora.FindAllStringSubmatch(prompt, -1) {
		weight, _ := strconv.ParseFloat(found[2], 64)
		out = append(out, AIResource{Name: found[1], Type: "lora", Weight: weight})
	}
	return tidyResources(out)
}

func tidyResources(list []AIResource) []AIResource {
	slices.SortStableFunc(list, func(a, b AIResource) int { return cmp.Compare(a.Name, b.Name) })
	return slices.CompactFunc(list, func(a, b AIResource) bool { return a.Name == b.Name })
}

var pngSignature = []byte("\x89PNG\r\n\x1a\n")

// pngText reads a PNG's text chunks before its image data, by keyword.
func pngText(r io.Reader) map[string]string {
	br := bufio.NewReader(r)
	head := make([]byte, len(pngSignature))
	if _, err := io.ReadFull(br, head); err != nil || !bytes.Equal(head, pngSignature) {
		return nil
	}
	texts := map[string]string{}
	for {
		var header [8]byte
		if _, err := io.ReadFull(br, header[:]); err != nil {
			return texts
		}
		length, kind := binary.BigEndian.Uint32(header[:4]), string(header[4:])
		if kind == "IDAT" || kind == "IEND" || length > MaxAIMetadataRead {
			return texts
		}
		data := make([]byte, length+4)
		if _, err := io.ReadFull(br, data); err != nil {
			return texts
		}
		data = data[:length]
		keyword, rest, ok := bytes.Cut(data, []byte{0})
		if !ok {
			continue
		}
		switch kind {
		case "tEXt":
			// The standard is Latin-1, though some tools write UTF-8.
			if utf8.Valid(rest) {
				texts[string(keyword)] = string(rest)
			} else {
				runes := make([]rune, len(rest))
				for i, b := range rest {
					runes[i] = rune(b)
				}
				texts[string(keyword)] = string(runes)
			}
		case "zTXt":
			if len(rest) > 0 {
				if text, err := inflate(rest[1:]); err == nil {
					texts[string(keyword)] = text
				}
			}
		case "iTXt":
			// Compression flag and method, then language and translated keyword, each ending in 0.
			if len(rest) < 2 {
				continue
			}
			compressed, rest := rest[0] == 1, rest[2:]
			_, rest, _ = bytes.Cut(rest, []byte{0})
			_, rest, _ = bytes.Cut(rest, []byte{0})
			if !compressed {
				texts[string(keyword)] = string(rest)
			} else if text, err := inflate(rest); err == nil {
				texts[string(keyword)] = text
			}
		}
	}
}

func inflate(data []byte) (string, error) {
	z, err := zlib.NewReader(bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	defer z.Close()
	text, err := io.ReadAll(io.LimitReader(z, MaxAIMetadataRead))
	return string(text), err
}

// MaxAIMetadataRead is how much of a file the badges read, and the most of a text chunk: PNG writers
// put text before the image, and ComfyUI's graphs are well under it.
const MaxAIMetadataRead = 8 << 20

// FetchAIMetadata reads the generation metadata of the image at raw, if any, from the head of the
// file only, where PNG writers put it; it fails only when the image can't be asked for.
func FetchAIMetadata(ctx context.Context, client *http.Client, raw string) (*AIMetadata, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=0-%d", MaxAIMetadataRead-1))
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusPartialContent {
		return nil, nil
	}
	if meta, ok := ReadAIMetadata(io.LimitReader(res.Body, MaxAIMetadataRead)); ok {
		return &meta, nil
	}
	return nil, nil
}

// ReadAIMetadata reads an image's generation metadata, and whether it has any.
func ReadAIMetadata(r io.Reader) (AIMetadata, bool) {
	texts := pngText(r)
	if parameters := texts["parameters"]; parameters != "" {
		return a1111(parameters), true
	}
	if graph := texts["prompt"]; graph != "" {
		return comfy(graph), true
	}
	if texts["workflow"] != "" {
		return AIMetadata{Tool: "ComfyUI"}, true
	}
	return AIMetadata{}, false
}

// a1111Settings is a line of settings, which starts with the first the writer has; a1111Setting is
// one this reads, quoted when it holds a comma or colon.
var (
	a1111Settings = regexp.MustCompile(`^(?:Steps|Sampler|Schedule type|CFG scale|Seed|Size|Model): `)
	a1111Setting  = regexp.MustCompile(`(?:^|, )(CFG scale|Model|Sampler|Schedule type|Seed|Steps): ("(?:[^"\\]|\\.)*"|[^,]+)`)
)

// a1111 reads Automatic1111's `parameters`: the prompt, a `Negative prompt:` line, then a last
// line of settings such as `Steps: 20, Seed: 42, Model: name`.
func a1111(text string) AIMetadata {
	meta := AIMetadata{Tool: "Automatic1111"}
	lines := strings.Split(strings.TrimSpace(text), "\n")
	settings := ""
	if last := lines[len(lines)-1]; a1111Settings.MatchString(last) {
		settings, lines = last, lines[:len(lines)-1]
	}
	prompt, negative := []string{}, []string{}
	target := &prompt
	for _, line := range lines {
		if rest, ok := strings.CutPrefix(line, "Negative prompt:"); ok {
			target, line = &negative, rest
		}
		*target = append(*target, line)
	}
	meta.Prompt = strings.TrimSpace(strings.Join(prompt, "\n"))
	meta.Negative = strings.TrimSpace(strings.Join(negative, "\n"))
	for _, setting := range a1111Setting.FindAllStringSubmatch(settings, -1) {
		value := strings.TrimSpace(setting[2])
		if quoted, err := strconv.Unquote(value); err == nil {
			value = quoted
		}
		switch setting[1] {
		case "CFG scale":
			meta.Guidance = value
		case "Model":
			meta.Model = value
		case "Sampler":
			meta.Sampler = value
		case "Schedule type":
			meta.Scheduler = value
		case "Seed":
			meta.Seed = value
		case "Steps":
			meta.Steps = value
		}
	}
	meta.Resources = PromptLoras(meta.Prompt)
	return meta
}

// sharedPrompt is a line that names the prompt it or the line after it holds, as people share them.
var sharedPrompt = regexp.MustCompile(`(?im)^[ \t*_>"“-]*(?:positive |full |image |video |my |the )?prompt(?: used)?[ \t*_"”]*:[ \t*_]*(?:\n+)?([^\n]{12,})`)

// ReadAIText reads the generation settings people paste into text: Automatic1111's block ending in
// its `Steps:` line, else a line such as `Prompt: a heron at dawn`.
func ReadAIText(text string) (AIMetadata, bool) {
	lines := strings.Split(text, "\n")
	for end, line := range lines {
		if !strings.HasPrefix(line, "Steps: ") || !strings.Contains(line, "Seed: ") {
			continue
		}
		// The block runs back to its prompt: past the negative prompt, to the blank line before it.
		last := end
		for i := end - 1; i >= 0; i-- {
			if strings.HasPrefix(lines[i], "Negative prompt:") {
				last = i
				break
			}
		}
		start, content := last, false
		for start > 0 && (!content || strings.TrimSpace(lines[start-1]) != "") {
			start--
			content = content || strings.TrimSpace(lines[start]) != ""
		}
		meta := a1111(strings.Join(lines[start:end+1], "\n"))
		meta.Prompt = strings.TrimSpace(strings.TrimPrefix(meta.Prompt, "Prompt:"))
		return meta, meta.Prompt != ""
	}
	if found := sharedPrompt.FindStringSubmatch(text); found != nil {
		return AIMetadata{Prompt: strings.TrimSpace(found[1])}, true
	}
	return AIMetadata{}, false
}

type comfyNode struct {
	Class  string                     `json:"class_type"`
	Inputs map[string]json.RawMessage `json:"inputs"`
}

// comfy reads ComfyUI's API graph: the sampler's seed, the texts its positive and negative inputs
// lead to, the checkpoint it loads and its LoRAs.
func comfy(graph string) AIMetadata {
	meta := AIMetadata{Tool: "ComfyUI"}
	var nodes map[string]comfyNode
	if json.Unmarshal([]byte(graph), &nodes) != nil {
		return meta
	}
	text := func(link json.RawMessage) string {
		var ref []json.RawMessage
		var id string
		if json.Unmarshal(link, &ref) != nil || len(ref) == 0 || json.Unmarshal(ref[0], &id) != nil {
			return ""
		}
		var value string
		_ = json.Unmarshal(nodes[id].Inputs["text"], &value)
		return strings.TrimSpace(value)
	}
	setting := func(raw json.RawMessage) string {
		var text string
		var number json.Number
		if json.Unmarshal(raw, &text) == nil {
			return text
		}
		_ = json.Unmarshal(raw, &number)
		return number.String()
	}
	for _, node := range nodes {
		switch {
		case strings.HasPrefix(node.Class, "LoraLoader"):
			if name := setting(node.Inputs["lora_name"]); name != "" {
				weight, _ := strconv.ParseFloat(setting(node.Inputs["strength_model"]), 64)
				meta.Resources = append(meta.Resources, AIResource{Name: fileTitle(name), Type: "lora", Weight: weight})
			}
		case strings.Contains(node.Class, "Sampler") && node.Inputs["positive"] != nil:
			meta.Prompt = text(node.Inputs["positive"])
			meta.Negative = text(node.Inputs["negative"])
			meta.Guidance, meta.Steps = setting(node.Inputs["cfg"]), setting(node.Inputs["steps"])
			meta.Sampler, meta.Scheduler = setting(node.Inputs["sampler_name"]), setting(node.Inputs["scheduler"])
			for _, key := range []string{"seed", "noise_seed"} {
				var seed json.Number
				if json.Unmarshal(node.Inputs[key], &seed) == nil && seed != "" {
					meta.Seed = seed.String()
				}
			}
		case strings.Contains(node.Class, "CheckpointLoader") || node.Class == "UNETLoader":
			for _, key := range []string{"ckpt_name", "unet_name"} {
				var name string
				if json.Unmarshal(node.Inputs[key], &name) == nil && name != "" {
					meta.Model = name
				}
			}
		}
	}
	meta.Resources = tidyResources(meta.Resources)
	return meta
}

// fileTitle is a model file's name without its folders and extension.
func fileTitle(name string) string {
	name = name[strings.LastIndexAny(name, `/\`)+1:]
	return strings.TrimSuffix(name, ".safetensors")
}

// keepAIMetadata gives an image arriving without a prompt (an upload or import) the prompt,
// negative prompt, model and seed its file names, so the gallery can recreate it.
func keepAIMetadata(record *store.Media, path string) {
	if record.Kind != "image" || record.Prompt != "" {
		return
	}
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()
	meta, ok := ReadAIMetadata(file)
	if !ok {
		return
	}
	metadata := map[string]any{}
	_ = json.Unmarshal(record.SourceMetadata, &metadata)
	metadata["metadata"] = meta.Tool
	if _, set := metadata["model_name"]; !set && meta.Model != "" {
		metadata["model_name"] = meta.Model
	}
	if _, set := metadata["generation"]; !set {
		metadata["generation"] = meta
	}
	if encoded, err := json.Marshal(metadata); err == nil {
		record.SourceMetadata = encoded
	}
	record.Settings.Negative = cmp.Or(record.Settings.Negative, meta.Negative)
	if seed, err := strconv.ParseUint(meta.Seed, 10, 64); err == nil && record.Settings.Seed == nil {
		record.Settings.Seed = &seed
	}
	record.Prompt = meta.Prompt
}
