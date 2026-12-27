package agent

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// ModelSizing is what a GGUF or safetensors header says about a model's memory footprint:
// its tensor payload bytes, architecture and FP16 KV-cache cost per token where known.
type ModelSizing struct {
	Format          string `json:"format,omitempty"`
	Architecture    string `json:"architecture,omitempty"`
	WeightBytes     int64  `json:"weightBytes,omitempty"`
	Layers          int    `json:"layers,omitempty"`
	ContextLength   int    `json:"contextLength,omitempty"`
	KVBytesPerToken int64  `json:"kvBytesPerToken,omitempty"`
}

// sizing answers what a GGUF or safetensors model file's header says of its weights and KV cache,
// empty for other formats or unreadable headers.
func (s *Server) sizing(w http.ResponseWriter, r *http.Request) {
	directory, name := r.PathValue("directory"), r.PathValue("name")
	if err := checkListed(directory, name); err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	s.mu.Lock()
	busy := s.busy(directory, name)
	s.mu.Unlock()
	if busy {
		problem(w, http.StatusConflict, "The file is still downloading")
		return
	}
	f, ok := s.locate(w, directory, r.URL.Query().Get("modelDir"), name)
	if !ok {
		return
	}
	var out ModelSizing
	if strings.HasSuffix(name, ".safetensors") || strings.HasSuffix(name, ".gguf") {
		file, err := f.root.Open(name)
		if err != nil {
			problem(w, http.StatusInternalServerError, "Could not read the file")
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			problem(w, http.StatusInternalServerError, "Could not read the file")
			return
		}
		if strings.HasSuffix(name, ".safetensors") {
			out = readSafetensorsSizing(file)
		} else {
			out = readGGUFSizing(file, info.Size())
		}
	}
	reply(w, http.StatusOK, out)
}

// readSafetensorsSizing sums tensor payload byte spans from a safetensors JSON header.
func readSafetensorsSizing(r io.Reader) ModelSizing {
	var size uint64
	if binary.Read(r, binary.LittleEndian, &size) != nil || size == 0 || size > maxHeader {
		return ModelSizing{}
	}
	var raw map[string]json.RawMessage
	if json.NewDecoder(io.LimitReader(r, int64(size))).Decode(&raw) != nil {
		return ModelSizing{}
	}
	var out ModelSizing
	for name, entry := range raw {
		if name == "__metadata__" {
			var meta map[string]string
			if json.Unmarshal(entry, &meta) == nil {
				if arch := meta["modelspec.architecture"]; arch != "" {
					out.Architecture = arch
				} else if arch := meta["architecture"]; arch != "" {
					out.Architecture = arch
				}
			}
			continue
		}
		var tensor struct {
			Offsets [2]int64 `json:"data_offsets"`
		}
		if json.Unmarshal(entry, &tensor) == nil && tensor.Offsets[0] >= 0 && tensor.Offsets[1] >= tensor.Offsets[0] {
			out.WeightBytes += tensor.Offsets[1] - tensor.Offsets[0]
		}
	}
	if out.WeightBytes > 0 {
		out.Format = "safetensors"
	}
	return out
}

const (
	ggufMagic        = "GGUF"
	maxGGUFEntries   = 1_000_000
	maxGGUFKeyBytes  = 64 << 10
	maxGGUFArrayCap  = 512
	maxGGUFNestDepth = 8
)

// GGUF metadata value type tags.
const (
	ggufUint8   uint32 = 0
	ggufInt8    uint32 = 1
	ggufUint16  uint32 = 2
	ggufInt16   uint32 = 3
	ggufUint32  uint32 = 4
	ggufInt32   uint32 = 5
	ggufFloat32 uint32 = 6
	ggufBool    uint32 = 7
	ggufString  uint32 = 8
	ggufArray   uint32 = 9
	ggufUint64  uint32 = 10
	ggufInt64   uint32 = 11
	ggufFloat64 uint32 = 12
)

type countReader struct {
	r io.Reader
	n int64
}

func (c *countReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// readGGUFSizing parses a GGUF v2/v3 header for architecture, KV cache geometry and tensor payload size.
func readGGUFSizing(r io.Reader, fileSize int64) ModelSizing {
	cr := &countReader{r: io.LimitReader(r, maxHeader)}
	br := bufio.NewReaderSize(cr, 32<<10)
	var magic [4]byte
	if _, err := io.ReadFull(br, magic[:]); err != nil || string(magic[:]) != ggufMagic {
		return ModelSizing{}
	}
	var version uint32
	var tensorCount, kvCount uint64
	if binary.Read(br, binary.LittleEndian, &version) != nil || (version != 2 && version != 3) {
		return ModelSizing{}
	}
	if binary.Read(br, binary.LittleEndian, &tensorCount) != nil || tensorCount > maxGGUFEntries {
		return ModelSizing{}
	}
	if binary.Read(br, binary.LittleEndian, &kvCount) != nil || kvCount > maxGGUFEntries {
		return ModelSizing{}
	}

	stringsKV := map[string]string{}
	intsKV := map[string]int64{}
	arraysKV := map[string][]int64{}

	for range kvCount {
		key, err := readGGUFString(br, maxGGUFKeyBytes)
		if err != nil {
			return ModelSizing{}
		}
		var typ uint32
		if binary.Read(br, binary.LittleEndian, &typ) != nil {
			return ModelSizing{}
		}
		want := wantGGUFKey(key)
		switch {
		case want && typ == ggufString:
			val, err := readGGUFString(br, maxGGUFKeyBytes)
			if err != nil {
				return ModelSizing{}
			}
			stringsKV[key] = val
		case want && isGGUFInt(typ):
			val, err := readGGUFInt(br, typ)
			if err != nil {
				return ModelSizing{}
			}
			intsKV[key] = val
		case want && typ == ggufArray:
			arr, err := readGGUFIntArray(br)
			if err != nil {
				return ModelSizing{}
			}
			if arr != nil {
				arraysKV[key] = arr
			}
		default:
			if err := skipGGUFValue(br, typ, 0); err != nil {
				return ModelSizing{}
			}
		}
	}

	// Skip tensor info records so we know the exact byte offset where tensor weights start.
	for range tensorCount {
		if err := skipGGUFString(br); err != nil {
			return ModelSizing{}
		}
		var ndims uint32
		if binary.Read(br, binary.LittleEndian, &ndims) != nil || ndims > 16 {
			return ModelSizing{}
		}
		if err := skipBytes(br, int64(ndims)*8+4+8); err != nil {
			return ModelSizing{}
		}
	}

	headerBytes := cr.n - int64(br.Buffered())
	alignment := int64(32)
	if a := intsKV["general.alignment"]; a > 0 && a <= 1<<20 {
		alignment = a
	}
	dataOffset := headerBytes
	if rem := dataOffset % alignment; rem != 0 {
		dataOffset += alignment - rem
	}

	out := ModelSizing{
		Format:       "gguf",
		Architecture: stringsKV["general.architecture"],
	}
	if fileSize > dataOffset {
		out.WeightBytes = fileSize - dataOffset
	}
	arch := out.Architecture
	if arch == "" {
		return out
	}
	layers := 0
	if n := intsKV[arch+".block_count"]; n > 0 {
		layers = int(n)
		out.Layers = layers
	}
	if ctxLen := intsKV[arch+".context_length"]; ctxLen > 0 {
		out.ContextLength = int(ctxLen)
	}

	embed := intsKV[arch+".embedding_length"]
	heads := intsKV[arch+".attention.head_count"]
	headDimK := intsKV[arch+".attention.key_length"]
	headDimV := intsKV[arch+".attention.value_length"]
	if headDimK <= 0 && embed > 0 && heads > 0 {
		headDimK = embed / heads
	}
	if headDimV <= 0 {
		headDimV = headDimK
	}
	if layers > 0 && headDimK > 0 && headDimV > 0 {
		var totalKVHeads int64
		if perLayer, ok := arraysKV[arch+".attention.head_count_kv"]; ok && len(perLayer) > 0 {
			for _, h := range perLayer {
				if h > 0 {
					totalKVHeads += h
				}
			}
		} else if kvHeads := intsKV[arch+".attention.head_count_kv"]; kvHeads > 0 {
			totalKVHeads = int64(layers) * kvHeads
		} else if heads > 0 {
			totalKVHeads = int64(layers) * heads
		}
		if totalKVHeads > 0 {
			// FP16 KV cache: 2 bytes per element for K and V.
			out.KVBytesPerToken = totalKVHeads * (headDimK + headDimV) * 2
		}
	}
	return out
}

func wantGGUFKey(key string) bool {
	if key == "general.architecture" || key == "general.alignment" {
		return true
	}
	for _, suffix := range []string{
		".block_count",
		".context_length",
		".embedding_length",
		".attention.head_count",
		".attention.head_count_kv",
		".attention.key_length",
		".attention.value_length",
	} {
		if strings.HasSuffix(key, suffix) {
			return true
		}
	}
	return false
}

func isGGUFInt(typ uint32) bool {
	switch typ {
	case ggufUint8, ggufInt8, ggufUint16, ggufInt16, ggufUint32, ggufInt32, ggufUint64, ggufInt64:
		return true
	}
	return false
}

func readGGUFInt(r io.Reader, typ uint32) (int64, error) {
	switch typ {
	case ggufUint8:
		var v uint8
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufInt8:
		var v int8
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufUint16:
		var v uint16
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufInt16:
		var v int16
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufUint32:
		var v uint32
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufInt32:
		var v int32
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufUint64:
		var v uint64
		err := binary.Read(r, binary.LittleEndian, &v)
		return int64(v), err
	case ggufInt64:
		var v int64
		err := binary.Read(r, binary.LittleEndian, &v)
		return v, err
	default:
		return 0, io.ErrUnexpectedEOF
	}
}

func readGGUFIntArray(r io.Reader) ([]int64, error) {
	var elemType uint32
	var count uint64
	if err := binary.Read(r, binary.LittleEndian, &elemType); err != nil {
		return nil, err
	}
	if err := binary.Read(r, binary.LittleEndian, &count); err != nil {
		return nil, err
	}
	if !isGGUFInt(elemType) || count > maxGGUFArrayCap {
		return nil, skipGGUFArrayBody(r, elemType, count, 1)
	}
	out := make([]int64, count)
	for i := range out {
		v, err := readGGUFInt(r, elemType)
		if err != nil {
			return nil, err
		}
		out[i] = v
	}
	return out, nil
}

func readGGUFString(r io.Reader, maxLen uint64) (string, error) {
	var n uint64
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		return "", err
	}
	if n > maxLen {
		return "", io.ErrUnexpectedEOF
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return "", err
	}
	return string(buf), nil
}

func skipGGUFString(r io.Reader) error {
	var n uint64
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		return err
	}
	if n > maxHeader {
		return io.ErrUnexpectedEOF
	}
	return skipBytes(r, int64(n))
}

func ggufFixedSize(typ uint32) int64 {
	switch typ {
	case ggufUint8, ggufInt8, ggufBool:
		return 1
	case ggufUint16, ggufInt16:
		return 2
	case ggufUint32, ggufInt32, ggufFloat32:
		return 4
	case ggufUint64, ggufInt64, ggufFloat64:
		return 8
	default:
		return -1
	}
}

func skipGGUFValue(r io.Reader, typ uint32, depth int) error {
	if depth > maxGGUFNestDepth {
		return io.ErrUnexpectedEOF
	}
	if size := ggufFixedSize(typ); size > 0 {
		return skipBytes(r, size)
	}
	switch typ {
	case ggufString:
		return skipGGUFString(r)
	case ggufArray:
		var elemType uint32
		var count uint64
		if err := binary.Read(r, binary.LittleEndian, &elemType); err != nil {
			return err
		}
		if err := binary.Read(r, binary.LittleEndian, &count); err != nil {
			return err
		}
		return skipGGUFArrayBody(r, elemType, count, depth+1)
	default:
		return io.ErrUnexpectedEOF
	}
}

func skipGGUFArrayBody(r io.Reader, elemType uint32, count uint64, depth int) error {
	if depth > maxGGUFNestDepth || count > maxHeader {
		return io.ErrUnexpectedEOF
	}
	if size := ggufFixedSize(elemType); size > 0 {
		total := count * uint64(size)
		if total > maxHeader {
			return io.ErrUnexpectedEOF
		}
		return skipBytes(r, int64(total))
	}
	for range count {
		if err := skipGGUFValue(r, elemType, depth); err != nil {
			return err
		}
	}
	return nil
}

func skipBytes(r io.Reader, n int64) error {
	if n <= 0 {
		return nil
	}
	_, err := io.CopyN(io.Discard, r, n)
	return err
}
