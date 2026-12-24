package agent

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

func TestHeaderReadsSafetensorsMetadata(t *testing.T) {
	f := newFixture(t, 1<<20, huggingFace(t, content, checksum(content)), civitaiFiles(t, content))
	header := []byte(`{"__metadata__":{"ss_base_model_version":"sdxl_base_v1-0"},"w":{"dtype":"F16","shape":[1],"data_offsets":[0,2]}}`)
	file := binary.LittleEndian.AppendUint64(nil, uint64(len(header)))
	if err := os.WriteFile(filepath.Join(f.loras, "ink.safetensors"), append(append(file, header...), 0, 0), 0o644); err != nil {
		t.Fatal(err)
	}
	metadata, err := f.client.Header(t.Context(), "loras", "ink.safetensors")
	if err != nil || metadata["ss_base_model_version"] != "sdxl_base_v1-0" {
		t.Fatalf("header: %v %v", metadata, err)
	}
	if err := os.WriteFile(filepath.Join(f.loras, "bare.safetensors"), []byte("short"), 0o644); err != nil {
		t.Fatal(err)
	}
	if metadata, err := f.client.Header(t.Context(), "loras", "bare.safetensors"); err != nil || len(metadata) != 0 {
		t.Fatalf("an unreadable header reads as none: %v %v", metadata, err)
	}
}
