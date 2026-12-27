package agent

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

func buildGGUF(t *testing.T, kvs []struct {
	key string
	typ uint32
	val any
}, payloadBytes int) []byte {
	t.Helper()
	var buf bytes.Buffer
	buf.WriteString("GGUF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(3))
	_ = binary.Write(&buf, binary.LittleEndian, uint64(1)) // 1 tensor
	_ = binary.Write(&buf, binary.LittleEndian, uint64(len(kvs)))
	writeStr := func(s string) {
		_ = binary.Write(&buf, binary.LittleEndian, uint64(len(s)))
		buf.WriteString(s)
	}
	for _, kv := range kvs {
		writeStr(kv.key)
		_ = binary.Write(&buf, binary.LittleEndian, kv.typ)
		switch kv.typ {
		case ggufString:
			writeStr(kv.val.(string))
		case ggufUint32:
			_ = binary.Write(&buf, binary.LittleEndian, kv.val.(uint32))
		case ggufArray:
			arr := kv.val.([]uint32)
			_ = binary.Write(&buf, binary.LittleEndian, ggufUint32)
			_ = binary.Write(&buf, binary.LittleEndian, uint64(len(arr)))
			for _, x := range arr {
				_ = binary.Write(&buf, binary.LittleEndian, x)
			}
		default:
			t.Fatalf("unsupported test gguf type %d", kv.typ)
		}
	}
	// One tensor info record: name, ndims=1, dim0=4, type=0, offset=0.
	writeStr("blk.0.attn_q.weight")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint64(4))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint64(0))
	// Align to 32 bytes.
	if rem := buf.Len() % 32; rem != 0 {
		buf.Write(make([]byte, 32-rem))
	}
	buf.Write(make([]byte, payloadBytes))
	return buf.Bytes()
}

func TestSizingReadsGGUFAndSafetensorsHeaders(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))

	// GGUF with standard GQA geometry: 32 layers, 8 KV heads, head_dim 128 -> 32*8*256*2 = 131072 B/tok.
	gguf := buildGGUF(t, []struct {
		key string
		typ uint32
		val any
	}{
		{"general.architecture", ggufString, "qwen3"},
		{"qwen3.block_count", ggufUint32, uint32(32)},
		{"qwen3.context_length", ggufUint32, uint32(32768)},
		{"qwen3.embedding_length", ggufUint32, uint32(4096)},
		{"qwen3.attention.head_count", ggufUint32, uint32(32)},
		{"qwen3.attention.head_count_kv", ggufUint32, uint32(8)},
		{"qwen3.attention.key_length", ggufUint32, uint32(128)},
		{"qwen3.attention.value_length", ggufUint32, uint32(128)},
	}, 4096)
	if err := os.WriteFile(filepath.Join(f.models, "qwen3.gguf"), gguf, 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := f.client.Sizing(t.Context(), "models", "", "qwen3.gguf")
	if err != nil || got.Format != "gguf" || got.Architecture != "qwen3" || got.WeightBytes != 4096 ||
		got.Layers != 32 || got.ContextLength != 32768 || got.KVBytesPerToken != 131072 {
		t.Fatalf("gguf sizing: %+v %v", got, err)
	}

	// Hybrid GGUF with per-layer head_count_kv array: only 2 of 4 layers hold KV cache.
	hybrid := buildGGUF(t, []struct {
		key string
		typ uint32
		val any
	}{
		{"general.architecture", ggufString, "qwen35"},
		{"qwen35.block_count", ggufUint32, uint32(4)},
		{"qwen35.attention.head_count", ggufUint32, uint32(16)},
		{"qwen35.attention.head_count_kv", ggufArray, []uint32{4, 0, 4, 0}},
		{"qwen35.attention.key_length", ggufUint32, uint32(128)},
	}, 2048)
	if err := os.WriteFile(filepath.Join(f.models, "hybrid.gguf"), hybrid, 0o644); err != nil {
		t.Fatal(err)
	}
	if h, err := f.client.Sizing(t.Context(), "models", "", "hybrid.gguf"); err != nil ||
		h.KVBytesPerToken != 8*256*2 || h.WeightBytes != 2048 {
		t.Fatalf("hybrid gguf sizing: %+v %v", h, err)
	}

	// Safetensors with two tensors totalling 1024 bytes.
	header := []byte(`{"__metadata__":{"modelspec.architecture":"flux-dev"},"a":{"dtype":"BF16","shape":[256],"data_offsets":[0,512]},"b":{"dtype":"BF16","shape":[256],"data_offsets":[512,1024]}}`)
	st := binary.LittleEndian.AppendUint64(nil, uint64(len(header)))
	st = append(append(st, header...), make([]byte, 1024)...)
	if err := os.WriteFile(filepath.Join(f.models, "flux.safetensors"), st, 0o644); err != nil {
		t.Fatal(err)
	}
	if s, err := f.client.Sizing(t.Context(), "models", "", "flux.safetensors"); err != nil ||
		s.Format != "safetensors" || s.Architecture != "flux-dev" || s.WeightBytes != 1024 {
		t.Fatalf("safetensors sizing: %+v %v", s, err)
	}

	// Non-GGUF/safetensors (.rad) returns empty sizing without error.
	if err := os.WriteFile(filepath.Join(f.models, "wan.rad"), []byte("radiance"), 0o644); err != nil {
		t.Fatal(err)
	}
	if r, err := f.client.Sizing(t.Context(), "models", "", "wan.rad"); err != nil || r.Format != "" || r.WeightBytes != 0 {
		t.Fatalf("rad sizing: %+v %v", r, err)
	}

	// Malformed headers (negative offsets, deeply nested arrays) fail safely to empty sizing.
	negHeader := []byte(`{"a":{"dtype":"BF16","shape":[256],"data_offsets":[-10,512]}}`)
	negST := append(binary.LittleEndian.AppendUint64(nil, uint64(len(negHeader))), negHeader...)
	if got := readSafetensorsSizing(bytes.NewReader(negST)); got.WeightBytes != 0 {
		t.Fatalf("negative safetensors offsets: %+v", got)
	}
	var nested bytes.Buffer
	nested.WriteString("GGUF")
	_ = binary.Write(&nested, binary.LittleEndian, uint32(3))
	_ = binary.Write(&nested, binary.LittleEndian, uint64(0))
	_ = binary.Write(&nested, binary.LittleEndian, uint64(1))
	_ = binary.Write(&nested, binary.LittleEndian, uint64(1))
	nested.WriteString("k")
	_ = binary.Write(&nested, binary.LittleEndian, ggufArray)
	for range maxGGUFNestDepth + 4 {
		_ = binary.Write(&nested, binary.LittleEndian, ggufArray)
		_ = binary.Write(&nested, binary.LittleEndian, uint64(1))
	}
	if got := readGGUFSizing(bytes.NewReader(nested.Bytes()), int64(nested.Len())); got.Format != "" {
		t.Fatalf("deeply nested gguf array should fail safely: %+v", got)
	}
}
