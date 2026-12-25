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
	small := suggestFleetEntry(agent.File{Directory: "models", Name: "ink.safetensors", Path: "/models/ink.safetensors", Size: 20e9}, entries, live)
	if small.Entry.TP != 1 || small.Entry.Name != "ink" || *small.Entry.LoRADir != dir || *small.Entry.MaxLoRAs != 4 {
		t.Fatalf("small: %+v", small.Entry)
	}
	if small.Text != "ink:\n    lora-dir: /loras\n    max-loras: 4\n    model: /models/ink.safetensors\n    tp: 1\n" {
		t.Errorf("text: %q", small.Text)
	}
	if large := suggestFleetEntry(agent.File{Name: "wan.rad", Path: "/models/wan.rad", Size: 40e9}, entries, live); large.Entry.TP != 2 ||
		!strings.Contains(large.Why[0], "takes 2 cards") {
		t.Errorf("large: %+v", large)
	}
}
