package library

import "testing"

func TestHeaderBaseOffersOnlyWhatACardTakes(t *testing.T) {
	t.Parallel()
	bases := map[string]string{"SDXL 1.0": "sdxl", "Flux.1 D": "flux", "SD 1.5": "sd15"}
	for header, want := range map[string]string{
		"sdxl_base_v1-0":                   "SDXL 1.0",
		"stable-diffusion-xl-v1-base/lora": "SDXL 1.0",
		"flux-1-dev/lora":                  "Flux.1 D",
		"flux-1-schnell/lora":              "",
		"sd_v1":                            "SD 1.5",
		"wan2.1":                           "",
	} {
		if got := headerBase(map[string]string{"modelspec.architecture": header}, bases); got != want {
			t.Errorf("%s: %q, want %q", header, got, want)
		}
	}
	modern := map[string]string{
		"Flux 2":           "flux2",
		"Z-Image":          "z_image",
		"Wan 2.1":          "wan21",
		"LTX-2":            "ltx2",
		"Qwen-Image":       "qwen_image",
		"MiniMax H3":       "minimax_h3",
		"MiniMax H3 Image": "minimax_h3_image",
	}
	for header, want := range map[string]string{
		"flux2-dev/lora":         "Flux 2",
		"zimage_turbo":           "Z-Image",
		"wan2.1_t2v_14b":         "Wan 2.1",
		"ltxv2_lora":             "LTX-2",
		"qwen_image_v1":          "Qwen-Image",
		"minimax_h3_style":       "MiniMax H3",
		"minimax_h3_image_style": "MiniMax H3 Image",
	} {
		if got := headerBase(map[string]string{"modelspec.architecture": header}, modern); got != want {
			t.Errorf("modern %s: %q, want %q", header, got, want)
		}
	}
	if base, fam := matchBase("ZImageTurbo", modern); base != "Z-Image" || fam != "z_image" {
		t.Errorf("matchBase(ZImageTurbo) = %q, %q; want Z-Image, z_image", base, fam)
	}
	if base, fam := matchBase("Wan Video 2.1 T2V", modern); base != "Wan 2.1" || fam != "wan21" {
		t.Errorf("matchBase(Wan Video 2.1 T2V) = %q, %q; want Wan 2.1, wan21", base, fam)
	}
}
