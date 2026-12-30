package media

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/store/items"
)

// Parameters is a generated picture's prompt and settings as Automatic1111's `parameters` text,
// which Civitai and other tools read: the prompt that ran with its LoRAs as tags, the negative
// prompt, then a line of the settings the record holds. name gives a model or LoRA its name.
func Parameters(m items.Media, name func(kind, id string) string) string {
	s := m.Settings
	lines := []string{cmp.Or(s.Sent, m.Prompt)}
	for _, lora := range s.LoRAs {
		lines[0] += fmt.Sprintf(" <lora:%s:%s>", name("lora", lora.Name), strconv.FormatFloat(lora.Strength, 'f', -1, 64))
	}
	if negative := cmp.Or(s.SentNegative, s.Negative); negative != "" {
		lines = append(lines, "Negative prompt: "+negative)
	}
	var settings []string
	add := func(key, value string) {
		if value == "" {
			return
		}
		// Automatic1111 quotes a value that would read as more settings.
		if strings.ContainsAny(value, ",:") {
			quoted, _ := json.Marshal(value)
			value = string(quoted)
		}
		settings = append(settings, key+": "+value)
	}
	if s.Steps != nil {
		add("Steps", strconv.FormatInt(*s.Steps, 10))
	}
	add("Sampler", s.Sampler)
	add("Schedule type", s.Scheduler)
	if s.Guidance != nil {
		add("CFG scale", strconv.FormatFloat(*s.Guidance, 'f', -1, 64))
	}
	if s.Seed != nil {
		add("Seed", strconv.FormatUint(*s.Seed, 10))
	}
	if m.Width > 0 && m.Height > 0 {
		add("Size", fmt.Sprintf("%dx%d", m.Width, m.Height))
	} else {
		add("Size", s.Size)
	}
	if m.Model != "" {
		add("Model", name("model", m.Model))
	}
	if len(settings) > 0 {
		lines = append(lines, strings.Join(settings, ", "))
	}
	return strings.Join(lines, "\n")
}

// WithParameters writes text into a PNG as its `parameters` text chunk as the file streams by,
// in place of any it has, without encoding the picture again; any other file passes unchanged.
func WithParameters(body io.ReadCloser, text string) io.ReadCloser {
	return struct {
		io.Reader
		io.Closer
	}{&pngParameters{file: bufio.NewReader(body), chunk: parametersChunk(text)}, body}
}

// parametersChunk is the chunk Automatic1111 writes: tEXt when the text is Latin-1, else iTXt.
func parametersChunk(text string) []byte {
	text = strings.ReplaceAll(strings.ToValidUTF8(text, ""), "\x00", "")
	body, latin := []byte("tEXtparameters\x00"), true
	for _, r := range text {
		if latin = r <= 0xff; !latin {
			break
		}
		body = append(body, byte(r))
	}
	if !latin {
		// Uncompressed, with no language or translated keyword.
		body = []byte("iTXtparameters\x00\x00\x00\x00\x00" + text)
	}
	chunk := binary.BigEndian.AppendUint32(nil, uint32(len(body)-4))
	chunk = append(chunk, body...)
	return binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(body))
}

// pngHead is a PNG's signature and its IHDR chunk, which comes first.
const pngHead = 8 + 8 + 13 + 4

type pngParameters struct {
	file  *bufio.Reader
	chunk []byte
	// part is what is being read: the head and the new chunk, one of the file's chunks, or the
	// rest of a file that isn't a PNG or has ended.
	part io.Reader
	rest bool
}

func (p *pngParameters) Read(b []byte) (int, error) {
	for {
		if p.part == nil {
			p.next()
		}
		n, err := p.part.Read(b)
		if err != io.EOF || p.rest {
			return n, err
		}
		p.part = nil
		if n > 0 {
			return n, nil
		}
	}
}

func (p *pngParameters) next() {
	if p.chunk != nil {
		head, _ := p.file.Peek(pngHead)
		if len(head) == pngHead && bytes.Equal(head[:8], pngSignature) && string(head[12:16]) == "IHDR" {
			p.part = io.MultiReader(io.LimitReader(p.file, pngHead), bytes.NewReader(p.chunk))
		} else {
			p.part, p.rest = p.file, true
		}
		p.chunk = nil
		return
	}
	for {
		// A chunk's length and type, then far enough to read a text chunk's keyword.
		head, _ := p.file.Peek(8 + len("parameters\x00"))
		if len(head) < 8 {
			p.part, p.rest = p.file, true
			return
		}
		size, kind := 12+int64(binary.BigEndian.Uint32(head[:4])), string(head[4:8])
		if (kind != "tEXt" && kind != "zTXt" && kind != "iTXt") || !bytes.HasPrefix(head[8:], []byte("parameters\x00")) {
			p.part = io.LimitReader(p.file, size)
			return
		}
		if _, err := p.file.Discard(int(size)); err != nil {
			p.part, p.rest = p.file, true
			return
		}
	}
}
