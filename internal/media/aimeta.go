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
	"unicode/utf16"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// AIMetadata is what an image says about the tool that made it: Automatic1111 (and Forge) write a
// PNG text chunk or EXIF UserComment `parameters`; ComfyUI writes its API graph as `prompt` and
// its editor graph as `workflow`.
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

// AIResource is a model or LoRA a file names, by its file's name or hash.
type AIResource struct {
	Name   string  `json:"name"`
	Type   string  `json:"type"`
	Weight float64 `json:"weight,omitempty"`
	Hash   string  `json:"hash,omitempty"`
}

// promptLora is how Automatic1111's prompts call a LoRA: <lora:name:0.8>.
var promptLora = regexp.MustCompile(`<(?:lora|lyco):([^:<>]+)(?::(-?[0-9.]+))?[^<>]*>`)

// PromptLoras reads the LoRAs a prompt calls, each once, A–Z.
func PromptLoras(prompt string) []AIResource {
	var out []AIResource
	for _, found := range promptLora.FindAllStringSubmatch(prompt, -1) {
		weight, _ := strconv.ParseFloat(found[2], 64)
		out = append(out, AIResource{Name: strings.TrimSpace(found[1]), Type: "lora", Weight: weight})
	}
	return tidyResources(out)
}

// WithoutLoras is a prompt without its LoRA calls, which only the tool that wrote them reads.
func WithoutLoras(prompt string) string {
	return strings.TrimSpace(promptLora.ReplaceAllString(prompt, ""))
}

func tidyResources(list []AIResource) []AIResource {
	slices.SortStableFunc(list, func(a, b AIResource) int { return cmp.Compare(a.Name, b.Name) })
	return slices.CompactFunc(list, func(a, b AIResource) bool { return a.Name == b.Name })
}

var (
	pngSignature  = []byte("\x89PNG\r\n\x1a\n")
	exifSignature = []byte("Exif\x00\x00")
)

// pngText reads a PNG's text chunks (before or after IDAT, up to MaxAIMetadataRead bytes), by keyword.
func pngText(br *bufio.Reader) map[string]string {
	head, err := br.Peek(len(pngSignature))
	if err != nil || !bytes.Equal(head, pngSignature) {
		return nil
	}
	_, _ = br.Discard(len(pngSignature))
	texts := map[string]string{}
	var seen int64 = int64(len(pngSignature))
	for seen < MaxAIMetadataRead {
		var header [8]byte
		if _, err := io.ReadFull(br, header[:]); err != nil {
			return texts
		}
		seen += 8
		length, kind := binary.BigEndian.Uint32(header[:4]), string(header[4:])
		if kind == "IEND" {
			return texts
		}
		if kind != "tEXt" && kind != "zTXt" && kind != "iTXt" {
			skip := int64(length) + 4
			if seen+skip > MaxAIMetadataRead {
				return texts
			}
			if _, err := io.CopyN(io.Discard, br, skip); err != nil {
				return texts
			}
			seen += skip
			continue
		}
		if length > MaxAIMetadataRead || seen+int64(length)+4 > MaxAIMetadataRead {
			return texts
		}
		data := make([]byte, length+4)
		if _, err := io.ReadFull(br, data); err != nil {
			return texts
		}
		seen += int64(length) + 4
		data = data[:length]
		keyword, rest, ok := bytes.Cut(data, []byte{0})
		if !ok {
			continue
		}
		switch kind {
		case "tEXt":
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
	return texts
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

// jpegText reads EXIF and COM segments from a JPEG stream, returning extracted text fields.
func jpegText(br *bufio.Reader) map[string]string {
	head, err := br.Peek(2)
	if err != nil || head[0] != 0xff || head[1] != 0xd8 {
		return nil
	}
	_, _ = br.Discard(2)
	texts := map[string]string{}
	for {
		var b [1]byte
		if _, err := io.ReadFull(br, b[:]); err != nil {
			return texts
		}
		if b[0] != 0xff {
			return texts
		}
		for b[0] == 0xff {
			if _, err := io.ReadFull(br, b[:]); err != nil {
				return texts
			}
		}
		marker := b[0]
		if marker == 0xda || marker == 0xd9 { // SOS or EOI
			return texts
		}
		if marker >= 0xd0 && marker <= 0xd8 || marker == 0x01 {
			continue
		}
		var lenBuf [2]byte
		if _, err := io.ReadFull(br, lenBuf[:]); err != nil {
			return texts
		}
		length := int(binary.BigEndian.Uint16(lenBuf[:])) - 2
		if length <= 0 || length > MaxAIMetadataRead {
			return texts
		}
		if marker != 0xe1 && marker != 0xfe {
			if _, err := io.CopyN(io.Discard, br, int64(length)); err != nil {
				return texts
			}
			continue
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(br, payload); err != nil {
			return texts
		}
		if marker == 0xfe {
			collectComment(texts, strings.TrimSpace(string(payload)))
		} else if bytes.HasPrefix(payload, exifSignature) {
			readExif(texts, payload[len(exifSignature):])
		}
	}
}

// webpText reads the EXIF chunk from a RIFF/WebP stream.
func webpText(br *bufio.Reader) map[string]string {
	head, err := br.Peek(12)
	if err != nil || string(head[:4]) != "RIFF" || string(head[8:12]) != "WEBP" {
		return nil
	}
	_, _ = br.Discard(12)
	texts := map[string]string{}
	var seen int64 = 12
	for seen < MaxAIMetadataRead {
		var hdr [8]byte
		if _, err := io.ReadFull(br, hdr[:]); err != nil {
			return texts
		}
		seen += 8
		fourcc := string(hdr[:4])
		size := int64(binary.LittleEndian.Uint32(hdr[4:8]))
		padded := size + (size & 1)
		if seen+padded > MaxAIMetadataRead {
			return texts
		}
		if fourcc != "EXIF" {
			if _, err := io.CopyN(io.Discard, br, padded); err != nil {
				return texts
			}
			seen += padded
			continue
		}
		payload := make([]byte, padded)
		if _, err := io.ReadFull(br, payload); err != nil {
			return texts
		}
		seen += padded
		payload = payload[:size]
		payload = bytes.TrimPrefix(payload, exifSignature)
		readExif(texts, payload)
		return texts
	}
	return texts
}

// readExif extracts UserComment (0x9286), ImageDescription (0x010e), Make (0x010f) and Model
// (0x0110) from a TIFF-formatted EXIF payload.
func readExif(texts map[string]string, tiff []byte) {
	if len(tiff) < 8 {
		return
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return
	}
	if order.Uint16(tiff[2:4]) != 42 {
		return
	}
	ifd0 := int(order.Uint32(tiff[4:8]))
	parseIFD(texts, tiff, order, ifd0, 0)
}

func parseIFD(texts map[string]string, tiff []byte, order binary.ByteOrder, offset, depth int) {
	if depth > 2 || offset < 0 || offset+2 > len(tiff) {
		return
	}
	count := int(order.Uint16(tiff[offset : offset+2]))
	pos := offset + 2
	for range count {
		if pos+12 > len(tiff) {
			return
		}
		tag := order.Uint16(tiff[pos : pos+2])
		typ := order.Uint16(tiff[pos+2 : pos+4])
		n := int(order.Uint32(tiff[pos+4 : pos+8]))
		valField := tiff[pos+8 : pos+12]
		pos += 12
		if tag == 0x8769 { // ExifIFDPointer
			parseIFD(texts, tiff, order, int(order.Uint32(valField)), depth+1)
			continue
		}
		if tag != 0x9286 && tag != 0x010e && tag != 0x010f && tag != 0x0110 {
			continue
		}
		if (typ != 2 && typ != 7) || n <= 0 || n > MaxAIMetadataRead {
			continue
		}
		var raw []byte
		if n <= 4 {
			raw = valField[:n]
		} else {
			start := int(order.Uint32(valField))
			if start < 0 || start+n > len(tiff) {
				continue
			}
			raw = tiff[start : start+n]
		}
		var value string
		if tag == 0x9286 {
			value = decodeUserComment(raw, order)
		} else {
			value = strings.TrimSpace(string(bytes.TrimRight(raw, "\x00")))
		}
		collectComment(texts, value)
	}
}

func decodeUserComment(raw []byte, order binary.ByteOrder) string {
	if len(raw) >= 8 {
		prefix := string(raw[:8])
		rest := raw[8:]
		switch {
		case strings.HasPrefix(prefix, "UNICODE"):
			return strings.TrimSpace(decodeUTF16(rest, order))
		case strings.HasPrefix(prefix, "ASCII"):
			return strings.TrimSpace(string(bytes.TrimRight(rest, "\x00")))
		case prefix == "\x00\x00\x00\x00\x00\x00\x00\x00":
			return strings.TrimSpace(string(bytes.TrimRight(rest, "\x00")))
		}
	}
	return strings.TrimSpace(string(bytes.TrimRight(raw, "\x00")))
}

func decodeUTF16(data []byte, defaultOrder binary.ByteOrder) string {
	order := defaultOrder
	if len(data) >= 2 {
		switch {
		case data[0] == 0xfe && data[1] == 0xff:
			order, data = binary.BigEndian, data[2:]
		case data[0] == 0xff && data[1] == 0xfe:
			order, data = binary.LittleEndian, data[2:]
		default:
			// A1111/Piexif often writes big-endian UTF-16 even in little-endian TIFFs; detect ASCII byte cadence.
			beZeros, leZeros := 0, 0
			for i := 0; i+1 < min(len(data), 64); i += 2 {
				if data[i] == 0 && data[i+1] != 0 {
					beZeros++
				} else if data[i] != 0 && data[i+1] == 0 {
					leZeros++
				}
			}
			if beZeros > leZeros {
				order = binary.BigEndian
			} else if leZeros > beZeros {
				order = binary.LittleEndian
			}
		}
	}
	words := make([]uint16, 0, len(data)/2)
	for i := 0; i+1 < len(data); i += 2 {
		w := order.Uint16(data[i : i+2])
		if w == 0 {
			break
		}
		words = append(words, w)
	}
	return string(utf16.Decode(words))
}

// collectComment classifies a free-form EXIF/JPEG comment into parameters, prompt or workflow.
func collectComment(texts map[string]string, value string) {
	if value == "" {
		return
	}
	if rest, ok := strings.CutPrefix(value, "Prompt:"); ok {
		if t := strings.TrimSpace(rest); strings.HasPrefix(t, "{") {
			texts["prompt"] = t
			return
		}
	}
	if rest, ok := strings.CutPrefix(value, "Workflow:"); ok {
		if t := strings.TrimSpace(rest); strings.HasPrefix(t, "{") {
			texts["workflow"] = t
			return
		}
	}
	if strings.HasPrefix(value, "{") && json.Valid([]byte(value)) {
		if strings.Contains(value, `"class_type"`) {
			texts["prompt"] = value
			return
		}
		if strings.Contains(value, `"nodes"`) && strings.Contains(value, `"links"`) {
			texts["workflow"] = value
			return
		}
	}
	// A1111 parameters always include a settings line or Negative prompt line.
	lines := strings.Split(value, "\n")
	if a1111Settings.MatchString(lines[len(lines)-1]) || strings.Contains(value, "\nNegative prompt:") {
		if texts["parameters"] == "" {
			texts["parameters"] = value
		}
	}
}

// MaxAIMetadataRead is how much of a file the badges read, and the most of a text chunk: PNG writers
// put text before the image, and ComfyUI's graphs are well under it.
const MaxAIMetadataRead = 8 << 20

// FetchAIMetadata reads the generation metadata of the image at raw, if any, from the head of the
// file only; it fails only when the image can't be asked for.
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

// ReadAIMetadata reads an image's generation metadata (PNG text chunks, JPEG EXIF/COM or WebP EXIF),
// and whether it has any.
func ReadAIMetadata(r io.Reader) (AIMetadata, bool) {
	br := bufio.NewReader(r)
	head, err := br.Peek(12)
	if err != nil && len(head) < 2 {
		return AIMetadata{}, false
	}
	var texts map[string]string
	switch {
	case len(head) >= len(pngSignature) && bytes.Equal(head[:len(pngSignature)], pngSignature):
		texts = pngText(br)
	case head[0] == 0xff && head[1] == 0xd8:
		texts = jpegText(br)
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP":
		texts = webpText(br)
	default:
		return AIMetadata{}, false
	}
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

// ReadComfy reads a ComfyUI API prompt graph JSON (either directly as nodes or wrapped under
// {"prompt": {...}}), returning its extracted generation metadata and whether any was found.
func ReadComfy(graph string) (AIMetadata, bool) {
	graph = strings.TrimSpace(graph)
	if graph == "" {
		return AIMetadata{}, false
	}
	var wrapped struct {
		Prompt json.RawMessage `json:"prompt"`
	}
	if json.Unmarshal([]byte(graph), &wrapped) == nil && len(wrapped.Prompt) > 0 && wrapped.Prompt[0] == '{' {
		graph = string(wrapped.Prompt)
	}
	meta := comfy(graph)
	has := meta.Prompt != "" || meta.Negative != "" || meta.Model != "" || meta.Seed != "" ||
		meta.Steps != "" || meta.Guidance != "" || len(meta.Resources) > 0
	return meta, has
}

// a1111Settings is a line of settings, which starts with the first the writer has; a1111Setting is
// one this reads, quoted when it holds a comma or colon.
var (
	a1111Settings = regexp.MustCompile(`^(?:Steps|Sampler|Schedule type|CFG scale|Distilled CFG Scale|Seed|Size|Model): `)
	a1111Setting  = regexp.MustCompile(`(?:^|, )(CFG scale|Distilled CFG Scale|Model|Sampler|Schedule type|Seed|Steps|Lora hashes): ("(?:[^"\\]|\\.)*"|[^,]+)`)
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
	var distilled, loraHashes string
	for _, setting := range a1111Setting.FindAllStringSubmatch(settings, -1) {
		value := strings.TrimSpace(setting[2])
		if quoted, err := strconv.Unquote(value); err == nil {
			value = quoted
		}
		switch setting[1] {
		case "CFG scale":
			meta.Guidance = value
		case "Distilled CFG Scale":
			distilled = value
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
		case "Lora hashes":
			loraHashes = value
		}
	}
	if distilled != "" && (meta.Guidance == "" || meta.Guidance == "1") {
		meta.Guidance = distilled
	}
	resources := PromptLoras(meta.Prompt)
	if loraHashes != "" {
		resources = mergeLoraHashes(resources, loraHashes)
	}
	meta.Resources = resources
	return meta
}

// mergeLoraHashes merges A1111's `Lora hashes: "name1: hash1, name2: hash2"` into resources,
// attaching hashes to LoRAs already found in the prompt and adding any that weren't.
func mergeLoraHashes(resources []AIResource, raw string) []AIResource {
	byName := map[string]int{}
	for i, r := range resources {
		byName[strings.ToLower(r.Name)] = i
	}
	for entry := range strings.SplitSeq(raw, ",") {
		name, hash, ok := strings.Cut(entry, ":")
		if !ok {
			continue
		}
		name, hash = strings.TrimSpace(name), strings.TrimSpace(hash)
		if name == "" || hash == "" {
			continue
		}
		if idx, exists := byName[strings.ToLower(name)]; exists {
			if resources[idx].Hash == "" {
				resources[idx].Hash = hash
			}
		} else {
			byName[strings.ToLower(name)] = len(resources)
			resources = append(resources, AIResource{Name: name, Type: "lora", Hash: hash})
		}
	}
	return tidyResources(resources)
}

// sharedPrompt is a line that names the prompt it or the line after it holds, as people share them.
var (
	sharedPrompt   = regexp.MustCompile(`(?im)^[ \t*_>"“-]*(?:positive |full |image |video |my |the )?prompt(?: used)?[ \t*_"”]*:[ \t*_]*(?:\n+)?([^\n]{12,})`)
	sharedFieldPat = regexp.MustCompile(`(?im)^[ \t*_>-]*(negative prompt|model|steps|cfg(?: scale)?|guidance|seed|sampler|scheduler)[ \t*_]*:[ \t*_]*([^\n]+)`)
)

// ReadAIText reads the generation settings people paste into text: Automatic1111's block ending in
// its `Steps:` line, else a labelled block such as `Prompt: a heron at dawn`.
func ReadAIText(text string) (AIMetadata, bool) {
	lines := strings.Split(text, "\n")
	for end, line := range lines {
		if !strings.HasPrefix(line, "Steps: ") ||
			(!strings.Contains(line, "Seed: ") && !strings.Contains(line, "Sampler: ") && !strings.Contains(line, "CFG scale: ")) {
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
		meta := AIMetadata{Prompt: strings.TrimSpace(found[1])}
		for _, m := range sharedFieldPat.FindAllStringSubmatch(text, -1) {
			val := strings.TrimSpace(strings.Trim(m[2], "*_` "))
			if val == "" || len(val) > 500 {
				continue
			}
			switch strings.ToLower(m[1]) {
			case "negative prompt":
				meta.Negative = cmp.Or(meta.Negative, val)
			case "model":
				meta.Model = cmp.Or(meta.Model, val)
			case "steps":
				meta.Steps = cmp.Or(meta.Steps, val)
			case "cfg", "cfg scale", "guidance":
				meta.Guidance = cmp.Or(meta.Guidance, val)
			case "seed":
				meta.Seed = cmp.Or(meta.Seed, val)
			case "sampler":
				meta.Sampler = cmp.Or(meta.Sampler, val)
			case "scheduler":
				meta.Scheduler = cmp.Or(meta.Scheduler, val)
			}
		}
		meta.Resources = PromptLoras(meta.Prompt)
		return meta, true
	}
	return AIMetadata{}, false
}

type comfyNode struct {
	Class  string                     `json:"class_type"`
	Inputs map[string]json.RawMessage `json:"inputs"`
}

// comfy reads ComfyUI's API graph: classic KSampler and modern SamplerCustomAdvanced (Flux, Wan,
// LTX, Qwen) samplers, recursive text/conditioning links, checkpoints/UNETs and LoRAs including
// Power Lora Loader (rgthree).
func comfy(graph string) AIMetadata {
	meta := AIMetadata{Tool: "ComfyUI"}
	var nodes map[string]comfyNode
	if json.Unmarshal([]byte(graph), &nodes) != nil {
		return meta
	}
	ids := make([]string, 0, len(nodes))
	for id := range nodes {
		ids = append(ids, id)
	}
	slices.Sort(ids)

	linkID := func(raw json.RawMessage) string {
		var ref []json.RawMessage
		var id string
		if json.Unmarshal(raw, &ref) == nil && len(ref) > 0 && json.Unmarshal(ref[0], &id) == nil {
			return id
		}
		return ""
	}
	setting := func(raw json.RawMessage) string {
		var text string
		var number json.Number
		if json.Unmarshal(raw, &text) == nil {
			return strings.TrimSpace(text)
		}
		if json.Unmarshal(raw, &number) == nil {
			return number.String()
		}
		return ""
	}
	// Resolve text through conditioning/guidance/string wrapper nodes, guarding against cycles.
	var resolveText func(raw json.RawMessage, seen map[string]bool) string
	resolveText = func(raw json.RawMessage, seen map[string]bool) string {
		if s := setting(raw); s != "" {
			return s
		}
		id := linkID(raw)
		if id == "" || seen[id] {
			return ""
		}
		seen[id] = true
		node, ok := nodes[id]
		if !ok {
			return ""
		}
		if strings.Contains(node.Class, "ConditioningZeroOut") {
			return ""
		}
		// Direct string inputs (prefer richer encoder input like t5xxl/text_g/text/prompt first).
		for _, key := range []string{"t5xxl", "text_g", "text", "prompt", "positive", "clip_l", "text_l", "string", "value"} {
			if rawVal, exists := node.Inputs[key]; exists {
				if val := resolveText(rawVal, seen); val != "" {
					return val
				}
			}
		}
		// Conditioning pass-through wrappers (FluxGuidance, ConditioningSetTimestepRange, etc.).
		for _, key := range []string{"conditioning", "conditioning_1", "conditioning_to"} {
			if rawVal, exists := node.Inputs[key]; exists {
				if val := resolveText(rawVal, seen); val != "" {
					return val
				}
			}
		}
		return ""
	}
	// Resolve a numeric/text setting either inline or from a linked node's matching key.
	resolveSetting := func(raw json.RawMessage, keys ...string) string {
		if s := setting(raw); s != "" {
			return s
		}
		if id := linkID(raw); id != "" {
			for _, k := range keys {
				if s := setting(nodes[id].Inputs[k]); s != "" {
					return s
				}
			}
		}
		return ""
	}
	// Pull FluxGuidance's guidance scalar if a conditioning chain passes through one.
	var findGuidance func(raw json.RawMessage, seen map[string]bool) string
	findGuidance = func(raw json.RawMessage, seen map[string]bool) string {
		id := linkID(raw)
		if id == "" || seen[id] {
			return ""
		}
		seen[id] = true
		node, ok := nodes[id]
		if !ok {
			return ""
		}
		if g := setting(node.Inputs["guidance"]); g != "" {
			return g
		}
		for _, key := range []string{"conditioning", "positive"} {
			if next, exists := node.Inputs[key]; exists {
				if g := findGuidance(next, seen); g != "" {
					return g
				}
			}
		}
		return ""
	}

	for _, id := range ids {
		node := nodes[id]
		lower := strings.ToLower(node.Class)
		switch {
		case strings.Contains(lower, "power lora loader"):
			for _, key := range slices.Sorted(func(yield func(string) bool) {
				for k := range node.Inputs {
					if !yield(k) {
						return
					}
				}
			}) {
				var entry struct {
					On       bool    `json:"on"`
					Lora     string  `json:"lora"`
					Strength float64 `json:"strength"`
				}
				if json.Unmarshal(node.Inputs[key], &entry) == nil && entry.On && entry.Lora != "" && entry.Lora != "None" {
					meta.Resources = append(meta.Resources, AIResource{Name: FileTitle(entry.Lora), Type: "lora", Weight: entry.Strength})
				}
			}
		case strings.Contains(lower, "lora"):
			name := cmp.Or(setting(node.Inputs["lora_name"]), setting(node.Inputs["lora"]))
			if name != "" && name != "None" {
				weight, _ := strconv.ParseFloat(cmp.Or(setting(node.Inputs["strength_model"]), setting(node.Inputs["strength"])), 64)
				meta.Resources = append(meta.Resources, AIResource{Name: FileTitle(name), Type: "lora", Weight: weight})
			}
		case strings.Contains(node.Class, "Sampler") && node.Inputs["positive"] != nil:
			if meta.Prompt == "" {
				meta.Prompt = resolveText(node.Inputs["positive"], map[string]bool{})
			}
			if meta.Negative == "" {
				meta.Negative = resolveText(node.Inputs["negative"], map[string]bool{})
			}
			meta.Guidance = cmp.Or(meta.Guidance, findGuidance(node.Inputs["positive"], map[string]bool{}), resolveSetting(node.Inputs["cfg"], "cfg", "value"))
			meta.Steps = cmp.Or(meta.Steps, resolveSetting(node.Inputs["steps"], "steps", "value"))
			meta.Sampler = cmp.Or(meta.Sampler, resolveSetting(node.Inputs["sampler_name"], "sampler_name"))
			meta.Scheduler = cmp.Or(meta.Scheduler, resolveSetting(node.Inputs["scheduler"], "scheduler"))
			for _, key := range []string{"seed", "noise_seed"} {
				if meta.Seed == "" {
					meta.Seed = resolveSetting(node.Inputs[key], "noise_seed", "seed", "value")
				}
			}
		case node.Class == "SamplerCustomAdvanced" || (strings.Contains(node.Class, "Sampler") && node.Inputs["guider"] != nil):
			if gid := linkID(node.Inputs["guider"]); gid != "" {
				guider := nodes[gid]
				pos := guider.Inputs["positive"]
				if pos == nil {
					pos = guider.Inputs["conditioning"]
				}
				if meta.Prompt == "" && pos != nil {
					meta.Prompt = resolveText(pos, map[string]bool{})
				}
				if meta.Negative == "" && guider.Inputs["negative"] != nil {
					meta.Negative = resolveText(guider.Inputs["negative"], map[string]bool{})
				}
				meta.Guidance = cmp.Or(meta.Guidance, findGuidance(pos, map[string]bool{}), resolveSetting(guider.Inputs["cfg"], "cfg", "value"))
			}
			meta.Seed = cmp.Or(meta.Seed, resolveSetting(node.Inputs["noise"], "noise_seed", "seed"))
			meta.Sampler = cmp.Or(meta.Sampler, resolveSetting(node.Inputs["sampler"], "sampler_name"))
			meta.Steps = cmp.Or(meta.Steps, resolveSetting(node.Inputs["sigmas"], "steps"))
			meta.Scheduler = cmp.Or(meta.Scheduler, resolveSetting(node.Inputs["sigmas"], "scheduler"))
		case strings.Contains(node.Class, "CheckpointLoader") || strings.Contains(node.Class, "UNETLoader") ||
			strings.Contains(node.Class, "UnetLoader") || strings.Contains(node.Class, "DiffusionModelLoader") ||
			strings.Contains(node.Class, "WanVideoModelLoader"):
			for _, key := range []string{"ckpt_name", "unet_name", "model_name", "model"} {
				if name := setting(node.Inputs[key]); name != "" && meta.Model == "" {
					meta.Model = name
				}
			}
		}
	}
	meta.Resources = tidyResources(meta.Resources)
	return meta
}

// FileTitle is a model file's name without its folders and extension.
func FileTitle(name string) string {
	name = name[strings.LastIndexAny(name, `/\`)+1:]
	return strings.TrimSuffix(name, ".safetensors")
}

// applyAIMetadata fills a media record's prompt, seed, negative prompt and source metadata from
// meta when the record does not already hold a prompt.
func applyAIMetadata(record *items.Media, meta AIMetadata) {
	if record.Prompt != "" || meta.Prompt == "" {
		return
	}
	metadata := map[string]any{}
	_ = json.Unmarshal(record.SourceMetadata, &metadata)
	if meta.Tool != "" {
		metadata["metadata"] = meta.Tool
	}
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
		record.Settings.Seed = (*provenance.Seed)(&seed)
	}
	record.Prompt = meta.Prompt
}

// keepAIMetadata gives an image arriving without a prompt (an upload or import) the prompt,
// negative prompt, model and seed its file names, so the gallery can recreate it.
func keepAIMetadata(record *items.Media, path string) {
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
	applyAIMetadata(record, meta)
}
