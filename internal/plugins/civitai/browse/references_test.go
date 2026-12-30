package browse

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/civitai/provenance"
)

func TestInstallTargetsAndDescriptions(t *testing.T) {
	t.Parallel()
	// A version stays in early access until the end Civitai names has passed.
	if !Early(ModelVersion{EarlyAccessEndsAt: "2999-01-01T00:00:00.000Z"}) || Early(ModelVersion{Availability: "Public", EarlyAccessEndsAt: "2020-01-01T00:00:00.000Z"}) {
		t.Fatal("early access should follow Civitai's availability and end date")
	}
	if got := markdown(`<h2>Use</h2><p>First &amp; <b>bold</b> at <a href="https://example.com/a">the page</a><br>next</p><ul><li>One</li><li><em>Two</em></li></ul>`); got != "### Use\n\nFirst & **bold** at [the page](https://example.com/a)\nnext\n\n- One\n- *Two*" {
		t.Fatalf("description = %q", got)
	}
	// weights marks the primary safetensors Model file as the install target.
	models := []Model{{
		ID: 1, Name: "Ink", Type: "LORA",
		Versions: []ModelVersion{{
			ID: 10, Name: "v1",
			Files: []ModelFile{
				{ID: 1, Name: "notes.txt", Type: "Training Data"},
				{ID: 2, Name: "ink.safetensors", Type: "Model", Primary: true},
			},
		}},
	}}
	if file := Weights(models[0].Versions[0]); file == nil || file.ID != 2 {
		t.Fatalf("weights picked %+v, want file 2", file)
	} else {
		file.Install = true
	}
	raw, _ := json.Marshal(models[0].Versions[0].Files)
	if !strings.Contains(string(raw), `"id":2`) || !strings.Contains(string(raw), `"install":true`) {
		t.Fatalf("encoded files missing install marker: %s", raw)
	}
}

func TestLoRAFilesTakeANameRadianceAccepts(t *testing.T) {
	t.Parallel()
	version := func(file string) ModelVersion {
		return ModelVersion{ID: 7, Name: "V2", Files: []ModelFile{{Name: file, Type: "Model"}}}
	}
	for _, c := range []struct{ model, file, want string }{
		{"Cinematic", "cinematic_v2.safetensors", "cinematic_v2.safetensors"},
		{"H3 Cinématique", "H3_Cinématique_V2.safetensors", "H3 Cinematique V2.safetensors"},
		{"夜景", "夜景.safetensors", "V2.safetensors"},
		{"Minimax H3 Cinematic V2", "x é.safetensors", "Minimax H3 Cinematic V2.safetensors"},
		{"Minimax H3 Cinematic v2", "x é.safetensors", "Minimax H3 Cinematic v2.safetensors"},
		{"Minimax H3 Cinematic XV2", "x é.safetensors", "Minimax H3 Cinematic XV2 V2.safetensors"},
	} {
		if got := LoraFile(c.model, version(c.file)); got != c.want {
			t.Errorf("%q, %q: %q, want %q", c.model, c.file, got, c.want)
		}
	}
	if unnamed := version("夜景.safetensors"); LoraFile("夜景", ModelVersion{ID: 7, Files: unnamed.Files}) != "Civitai 7.safetensors" {
		t.Error("a name with no ASCII left should fall back to the version's ID")
	}
	if LoraFile("x", ModelVersion{}) != "" || loraID("H3 Cinématique", version("x é.safetensors")) != "H3 Cinematique V2" {
		t.Error("a version without a file has no name, and its Library key is the installed name")
	}
	if !provenance.IsLora("LORA") || !provenance.IsLora("LoCon") || !provenance.IsLora("DoRA") || provenance.IsLora("Checkpoint") {
		t.Error("isLora should accept LORA, LoCon and DoRA")
	}
	// Prefer a clean .safetensors file over a .pt or flagged file even when another is marked primary.
	picked := Weights(ModelVersion{Files: []ModelFile{
		{Name: "model.pt", Type: "Model", Primary: true},
		{Name: "flagged.safetensors", Type: "Model", Primary: true, PickleScan: "Danger"},
		{Name: "clean.safetensors", Type: "Model", Primary: false, PickleScan: "Success"},
	}})
	if picked == nil || picked.Name != "clean.safetensors" {
		t.Fatalf("weights picked %+v; want clean.safetensors", picked)
	}
}
