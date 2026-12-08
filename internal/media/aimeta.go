package media

import (
	"bufio"
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// AIMetadata is what an image says about the tool that made it: Automatic1111 (and Forge) write a
// PNG text chunk `parameters`; ComfyUI writes its API graph as `prompt` and its editor graph as
// `workflow`.
type AIMetadata struct {
	Tool     string `json:"tool"`
	Prompt   string `json:"prompt,omitempty"`
	Negative string `json:"negative,omitempty"`
	Model    string `json:"model,omitempty"`
	Seed     string `json:"seed,omitempty"`
}

var pngSignature = []byte("\x89PNG\r\n\x1a\n")

// maxTextChunk bounds a text chunk Studio reads; ComfyUI's graphs are well under it.
const maxTextChunk = 8 << 20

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
		if kind == "IDAT" || kind == "IEND" || length > maxTextChunk {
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
			texts[string(keyword)] = string(rest)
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
	text, err := io.ReadAll(io.LimitReader(z, maxTextChunk))
	return string(text), err
}

// MaxAIMetadataRead is how much of a file the badges read: PNG writers put text before the image.
const MaxAIMetadataRead = 8 << 20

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

var a1111Setting = regexp.MustCompile(`(?:^|, )(Seed|Model): ([^,]+)`)

// a1111 reads Automatic1111's `parameters`: the prompt, a `Negative prompt:` line, then a last
// line of settings such as `Steps: 20, Seed: 42, Model: name`.
func a1111(text string) AIMetadata {
	meta := AIMetadata{Tool: "Automatic1111"}
	lines := strings.Split(strings.TrimSpace(text), "\n")
	settings := ""
	if last := lines[len(lines)-1]; strings.HasPrefix(last, "Steps: ") {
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
		if setting[1] == "Seed" {
			meta.Seed = strings.TrimSpace(setting[2])
		} else {
			meta.Model = strings.TrimSpace(setting[2])
		}
	}
	return meta
}

type comfyNode struct {
	Class  string                     `json:"class_type"`
	Inputs map[string]json.RawMessage `json:"inputs"`
}

// comfy reads ComfyUI's API graph: the sampler's seed, the texts its positive and negative inputs
// lead to, and the checkpoint it loads.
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
	for _, node := range nodes {
		switch {
		case strings.Contains(node.Class, "Sampler") && node.Inputs["positive"] != nil:
			meta.Prompt = text(node.Inputs["positive"])
			meta.Negative = text(node.Inputs["negative"])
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
	return meta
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
	params := map[string]any{}
	_ = json.Unmarshal(record.Params, &params)
	params["metadata"] = meta.Tool
	for key, value := range map[string]string{"negative_prompt": meta.Negative, "model_name": meta.Model} {
		if _, set := params[key]; !set && value != "" {
			params[key] = value
		}
	}
	// The composer reads a seed as a number.
	if seed, err := strconv.ParseInt(meta.Seed, 10, 64); err == nil && params["seed"] == nil {
		params["seed"] = seed
	}
	if encoded, err := json.Marshal(params); err == nil {
		record.Params = encoded
	}
	record.Prompt = meta.Prompt
}
