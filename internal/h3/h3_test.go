package h3

import (
	"strings"
	"testing"
)

func TestDescriptiveDropsTheFormat(t *testing.T) {
	prompt := FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, a fisherman mends a net. [Shot 2] At 00:03.000, the old fisherman (S1) says: <d>[English] Tide's turning.</d>\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	got := strings.Join(strings.Fields(Descriptive(prompt)), " ")
	if want := "Live-action, a fisherman mends a net. the old fisherman says: Tide's turning. Gulls. N/A"; got != want {
		t.Errorf("Descriptive = %q, want %q", got, want)
	}
}
