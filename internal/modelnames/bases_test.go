package modelnames

import "testing"

func TestBaseSuitsMatchesModernFamiliesWithoutConflatingVersions(t *testing.T) {
	t.Parallel()
	yes := [][2]string{
		{"Krea 2", "Krea 2"},
		{"Krea 2 Turbo", "Krea 2"},
		{"ZImageTurbo", "Z-Image"},
		{"Z-Image Turbo", "ZImageTurbo"},
		{"SDXL 1.0", "SDXL"},
		{"SDXL Lightning", "SDXL 1.0"},
		{"Flux.1 D", "Flux 1"},
		{"Flux.1 D", "Flux.1 Dev"},
		{"Flux.1 Dev", "Flux.1 D"},
		{"Flux.1 S", "Flux.1 Schnell"},
		{"Flux.2 D", "Flux 2"},
		{"Flux.2 Dev", "Flux.2 D"},
		{"Flux.2 Klein 9B-base", "Flux 2 Klein 9B"},
		{"Qwen", "Qwen-Image"},
		{"Qwen-Image", "Qwen"},
		{"Qwen Image", "Qwen-Image"},
		{"Qwen-Image 2.1", "Qwen 2.1"},
		{"Wan Video 2.1 T2V", "Wan 2.1"},
		{"Wan Video 2.2 T2V-A14B", "Wan 2.2"},
		{"LTXV 2", "LTX-2"},
		{"LTXV2", "LTX-2"},
		{"LTX-Video", "LTXV"},
		{"MiniMax H3", "H3"},
		{"MiniMax H3 Image", "MiniMax H3 Image"},
		{"MiniMax H3 Image Turbo", "MiniMax H3 Image"},
		{"MiniMax H3 Turbo", "MiniMax H3"},
		{"FastH3", "MiniMax H3"},
		{"H3", "FastH3"},
		{"HiDream", "HiDream-I1"},
		{"HiDream-I1", "HiDream"},
		{"SD 3.5", "SD3.5"},
		{"SD 1.5", "SD1.5"},
		{"Chroma", "Chroma"},
		{"MOSS", "MOSS"},
		{"Sana", "Sana"},
		{"Illustrious", "Illustrious"},
		{"Pony", "Pony"},
		{"NoobAI", "NoobAI"},
	}
	for _, pair := range yes {
		if !BaseSuits(pair[0], pair[1]) {
			t.Errorf("BaseSuits(%q, %q) = false; want true", pair[0], pair[1])
		}
	}
	no := [][2]string{
		{"", "SDXL"},
		{"SDXL", ""},
		{"Qwen 2.1", "Qwen 2"},
		{"Qwen-Image 2.1", "Qwen-Image"},
		{"Krea 2", "Krea 2 Turbo"},
		{"Illustrious", "SDXL"},
		{"Pony", "SDXL"},
		{"NoobAI", "SDXL"},
		{"Flux.1 S", "Flux.1 D"},
		{"Flux.1 D", "Flux"},
		{"Flux.2 D", "Flux"},
		{"Flux.2 D", "Flux.1 D"},
		{"Wan Video 2.2 T2V", "Wan 2.1"},
		{"LTXV 2", "LTX-Video"},
		{"LTX-Video", "LTX-2"},
		{"MiniMax H3", "MiniMax H3 Image"},
		{"MiniMax H3 Image", "MiniMax H3"},
		{"MiniMax H3 Image Turbo", "FastH3"},
	}
	for _, pair := range no {
		if BaseSuits(pair[0], pair[1]) {
			t.Errorf("BaseSuits(%q, %q) = true; want false", pair[0], pair[1])
		}
	}
}

// H3's image and video models share a name, so only what a base says it makes tells them apart.
func TestBaseSuitsKeepsImagesAndVideosApart(t *testing.T) {
	t.Parallel()
	images := []string{"MiniMax H3 Image", "MiniMax H3 Image Turbo", "MiniMax H3 Turbo Image", "MiniMax H3 T2I", "MiniMax H3 I2I", "H3 Image", "minimax_h3_turbo_image"}
	videos := []string{"MiniMax H3", "FastH3", "H3", "MiniMax H3 Turbo", "MiniMax H3 Video", "MiniMax H3 FL2V", "MiniMax H3 REF2V", "MiniMax H3 I2V", "MiniMax H3 T2V", "MiniMax H3 Image to Video"}
	for _, image := range images {
		for _, taken := range []string{"MiniMax H3 Image", "H3 Image"} {
			if !BaseSuits(image, taken) {
				t.Errorf("BaseSuits(%q, %q) = false; want true", image, taken)
			}
		}
		for _, video := range videos {
			if BaseSuits(image, video) || BaseSuits(video, image) {
				t.Errorf("%q and %q suit each other", image, video)
			}
		}
	}
	for _, video := range videos {
		for _, taken := range []string{"MiniMax H3", "FastH3", "H3", "MiniMax H3 Video"} {
			if !BaseSuits(video, taken) {
				t.Errorf("BaseSuits(%q, %q) = false; want true", video, taken)
			}
		}
	}
	for _, c := range []struct {
		base, taken string
		want        bool
	}{
		{"MiniMax H3 2.0 Image", "MiniMax H3", false},
		{"MiniMax H3 2.0 Image", "MiniMax H3 2.0 Image", true},
		{"Flux 3 Video", "Flux 3", false},
		{"Flux 3 Video", "Flux 3 Video", true},
		{"Flux 3 Image", "Flux 3 Video", false},
		{"Flux 3", "Flux 3 Video", false},
		{"Hunyuan Video", "Hunyuan", false},
		{"Hunyuan Video", "Hunyuan Video", true},
		{"Wan Video 2.7", "Wan Image 2.7", false},
		{"Wan Image 2.7", "Wan Video 2.7", false},
		{"Wan Video 2.7", "Wan 2.7", true},
		{"Wan 2.7 Image", "Wan 2.7", false},
		{"Wan 2.1", "Wan Video 2.1", true},
		{"LTX-2 I2V", "LTX-2", true},
	} {
		if got := BaseSuits(c.base, c.taken); got != c.want {
			t.Errorf("BaseSuits(%q, %q) = %t; want %t", c.base, c.taken, got, c.want)
		}
	}
}
