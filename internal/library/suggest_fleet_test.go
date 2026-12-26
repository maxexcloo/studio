package library

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A model file is suggested on as many cards as its size needs, with the LoRA folder and slots most
// entries share, and as the lines the fleet file would hold.
func TestSuggestFleetEntryFromTheFileAndTheCards(t *testing.T) {
	t.Parallel()
	dir, other, slots := "/loras", "/elsewhere", 4
	entries := agent.Fleet{Models: []agent.FleetModel{
		{Name: "a", LoRADir: &dir, MaxLoRAs: &slots}, {Name: "b", LoRADir: &dir}, {Name: "c", LoRADir: &other},
	}}
	// Two cards of 32 GB: one with 12 GB free beside a 20 GB resident model, one with 32 GB free.
	// A parked/cold model's Charge is not resident on the cards and must not inflate card memory.
	live := radiance.Fleet{Cards: []radiance.FleetCard{{Card: 0, FreeBytes: 12e9}, {Card: 1, FreeBytes: 32e9}},
		Models: []radiance.FleetModel{
			{ID: "a", State: "resident", TP: 1, Charge: 20e9},
			{ID: "b", State: "parked", TP: 2, Charge: 30e9},
		}}
	small := suggestFleetEntry(agent.File{Directory: "models", Name: "ink.safetensors", Path: "/models/ink.safetensors", Size: 20e9}, nil, entries, live)
	if small.Entry.TP != 1 || small.Entry.Name != "ink" || *small.Entry.LoRADir != dir || *small.Entry.MaxLoRAs != 4 {
		t.Fatalf("small: %+v", small.Entry)
	}
	if small.Text != "ink:\n    lora-dir: /loras\n    max-loras: 4\n    model: /models/ink.safetensors\n    tp: 1\n" {
		t.Errorf("text: %q", small.Text)
	}
	if large := suggestFleetEntry(agent.File{Name: "wan.rad", Path: "/models/wan.rad", Size: 40e9}, nil, entries, live); large.Entry.TP != 2 ||
		!strings.Contains(large.Why[0], "takes 2 cards") {
		t.Errorf("large: %+v", large)
	}
}

func TestSuggestFleetEntryUsesHeaderSizingAndCardTotalBytes(t *testing.T) {
	t.Parallel()
	live := radiance.Fleet{Cards: []radiance.FleetCard{
		{Card: 0, FreeBytes: 4e9, TotalBytes: 32e9},
		{Card: 1, FreeBytes: 32e9, TotalBytes: 32e9},
	}}
	// A 28 GB MoE GGUF with tiny GQA KV cache fits on 1 card with header sizing (flat 1.2× = 33.6 GB -> 2 cards).
	moe := suggestFleetEntry(
		agent.File{Directory: "models", Name: "qwen3-moe.gguf", Path: "/models/qwen3-moe.gguf", Size: 28e9},
		&agent.ModelSizing{Format: "gguf", Architecture: "qwen3moe", WeightBytes: 28e9, Layers: 48, ContextLength: 131072, KVBytesPerToken: 65536},
		agent.Fleet{},
		live,
	)
	if moe.Entry.TP != 1 || !strings.Contains(moe.Why[0], "qwen3moe GGUF") || !strings.Contains(moe.Why[0], "16k context") {
		t.Fatalf("moe suggestion: %+v", moe)
	}
	// A 24 GB dense GGUF with large KV cache spills onto 2 cards (flat 1.2× = 28.8 GB -> 1 card).
	dense := suggestFleetEntry(
		agent.File{Directory: "models", Name: "dense.gguf", Path: "/models/dense.gguf", Size: 24e9},
		&agent.ModelSizing{Format: "gguf", Architecture: "llama", WeightBytes: 24e9, Layers: 80, ContextLength: 16384, KVBytesPerToken: 524288},
		agent.Fleet{},
		live,
	)
	if dense.Entry.TP != 2 || !strings.Contains(dense.Why[0], "takes 2 cards") {
		t.Fatalf("dense suggestion: %+v", dense)
	}
	// A filename with spaces/parentheses is sanitised to a valid Radiance ID, and a model exceeding
	// total fleet VRAM explains that it needs more cards than Radiance has.
	oversized := suggestFleetEntry(
		agent.File{Directory: "models", Name: "Qwen 3 (Q4_K_M).gguf", Path: "/models/Qwen 3 (Q4_K_M).gguf", Size: 80e9},
		&agent.ModelSizing{Format: "gguf", Architecture: "qwen3", WeightBytes: 80e9, Layers: 40, ContextLength: 16384, KVBytesPerToken: 65536},
		agent.Fleet{},
		live,
	)
	if oversized.Entry.Name != "Qwen-3-Q4_K_M" || oversized.Entry.TP != 2 || !strings.Contains(oversized.Why[0], "more than the 2 cards Radiance has") {
		t.Fatalf("oversized suggestion: %+v", oversized)
	}
}
