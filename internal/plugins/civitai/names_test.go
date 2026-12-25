package civitai

import "testing"

func TestLoRAFilesTakeANameRadianceAccepts(t *testing.T) {
	t.Parallel()
	version := func(file string) modelVersion {
		return modelVersion{ID: 7, Name: "V2", Files: []modelFile{{Name: file, Type: "Model"}}}
	}
	for _, c := range []struct{ model, file, want string }{
		{"Cinematic", "cinematic_v2.safetensors", "cinematic_v2.safetensors"},
		{"H3 Cinématique", "H3_Cinématique_V2.safetensors", "H3 Cinematique V2.safetensors"},
		{"夜景", "夜景.safetensors", "V2.safetensors"},
		{"Minimax H3 Cinematic V2", "x é.safetensors", "Minimax H3 Cinematic V2.safetensors"},
		{"Minimax H3 Cinematic v2", "x é.safetensors", "Minimax H3 Cinematic v2.safetensors"},
		{"Minimax H3 Cinematic XV2", "x é.safetensors", "Minimax H3 Cinematic XV2 V2.safetensors"},
	} {
		if got := loraFile(c.model, version(c.file)); got != c.want {
			t.Errorf("%q, %q: %q, want %q", c.model, c.file, got, c.want)
		}
	}
	if unnamed := version("夜景.safetensors"); loraFile("夜景", modelVersion{ID: 7, Files: unnamed.Files}) != "Civitai 7.safetensors" {
		t.Error("a name with no ASCII left should fall back to the version's ID")
	}
	if loraFile("x", modelVersion{}) != "" || loraID("H3 Cinématique", version("x é.safetensors")) != "H3 Cinematique V2" {
		t.Error("a version without a file has no name, and its Library key is the installed name")
	}
}
