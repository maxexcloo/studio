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
}
