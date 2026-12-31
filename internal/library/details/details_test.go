package details

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/writer"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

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
		"minimax_h3_turbo_image": "MiniMax H3 Image",
		"minimax_h3_t2i/lora":    "MiniMax H3 Image",
		"minimax_h3_fl2v/lora":   "MiniMax H3",
		"MiniMax-H3/Image":       "MiniMax H3 Image",
		"MiniMax-H3/Video":       "MiniMax H3",
	} {
		if got := headerBase(map[string]string{"modelspec.architecture": header}, modern); got != want {
			t.Errorf("modern %s: %q, want %q", header, got, want)
		}
	}
	for _, c := range []struct {
		header map[string]string
		takes  []string
		want   string
	}{
		{map[string]string{"modelspec.architecture": "krea2"}, []string{"Krea 2"}, "Krea 2"},
		{map[string]string{"modelspec.architecture": "wan2.5"}, []string{"Wan 2.5"}, "Wan 2.5"},
		{map[string]string{"modelspec.architecture": "ltx2.3"}, []string{"LTX-2", "LTX-2.3"}, "LTX-2.3"},
		{map[string]string{"modelspec.architecture": "ltx2.3"}, []string{"LTX-2.3"}, "LTX-2.3"},
		{map[string]string{"modelspec.architecture": "qwen_image_2.1"}, []string{"Qwen 2.1", "Qwen-Image"}, "Qwen 2.1"},
		{map[string]string{"modelspec.architecture": "flux2-klein-9b"}, []string{"Flux 2", "Flux 2 Klein 9B"}, "Flux 2 Klein 9B"},
		{map[string]string{"ss_base_model_version": "flux1"}, []string{"Flux.1 D"}, "Flux.1 D"},
		{map[string]string{"ss_base_model_version": "flux1", "modelspec.architecture": "flux-1-schnell/lora"}, []string{"Flux.1 D"}, ""},
		{map[string]string{"ss_base_model_version": "qwen_image", "ss_sd_model_name": "Qwen/Qwen-Image-2.1"}, []string{"Qwen 2.1", "Qwen-Image"}, "Qwen 2.1"},
		{map[string]string{"ss_base_model_version": "sdxl_base_v1-0", "ss_sd_model_name": "ponyDiffusionV6XL.safetensors"}, []string{"Pony", "SDXL 1.0"}, "Pony"},
		{map[string]string{"ss_base_model_version": "sdxl_base_v1-0", "ss_sd_model_name": "ponyDiffusionV6XL.safetensors"}, []string{"SDXL 1.0"}, ""},
	} {
		takes := map[string]string{}
		for _, base := range c.takes {
			takes[base] = "family"
		}
		if got := headerBase(c.header, takes); got != c.want {
			t.Errorf("%v on %v: %q, want %q", c.header, c.takes, got, c.want)
		}
	}
	if base, fam := matchBase("ZImageTurbo", modern); base != "Z-Image" || fam != "z_image" {
		t.Errorf("matchBase(ZImageTurbo) = %q, %q; want Z-Image, z_image", base, fam)
	}
	if base, fam := matchBase("Wan Video 2.1 T2V", modern); base != "Wan 2.1" || fam != "wan21" {
		t.Errorf("matchBase(Wan Video 2.1 T2V) = %q, %q; want Wan 2.1, wan21", base, fam)
	}
	for base, want := range map[string]string{
		"MiniMax H3 Turbo Image": "MiniMax H3 Image",
		"MiniMax H3 T2I":         "MiniMax H3 Image",
		"minimax_h3_turbo_image": "MiniMax H3 Image",
		"MiniMax H3 Video":       "MiniMax H3",
		"MiniMax H3 FL2V":        "MiniMax H3",
		"FastH3":                 "MiniMax H3",
	} {
		if got, fam := matchBase(base, modern); got != want || fam != modern[want] {
			t.Errorf("matchBase(%s) = %q, %q; want %q, %q", base, got, fam, want, modern[want])
		}
		// Where only the other kind is served, nothing stands in for it.
		others := map[string]string{}
		for taken, family := range modern {
			if taken != want {
				others[taken] = family
			}
		}
		if got, _ := matchBase(base, others); got != "" {
			t.Errorf("matchBase(%s) without %s = %q; want none", base, want, got)
		}
	}
}

// A source's description says which strengths suit a LoRA, in words of its own.
func TestStrengthsInADescription(t *testing.T) {
	t.Parallel()
	for said, want := range map[string]struct {
		low, high, usual float64
		ok               bool
	}{
		"Soft fog. Strength 0.4-1.0+":                     {0.4, 1, 0.7, true},
		"Recommended strength: 0.4 – 0.8.":                {0.4, 0.8, 0.6, true},
		"Slider -4 to +4 (normal -2 to +2)":               {-4, 4, 0, true},
		"Fog weight slider (-5 thin to +5 heavy)":         {-5, 5, 0, true},
		"Tested strength 1.0, 8 steps":                    {1, 1, 1, true},
		"Trained on 40 pictures for 2000 steps":           {},
		"Weights from 200 to 400 pictures":                {200, 400, 300, false},
		"Strengthens the light in 3 to 5 pictures of fog": {},
	} {
		low, high, ok := strengthsIn(said)
		if ok != want.ok || ok && (low != want.low || high != want.high || usualStrength(low, high) != want.usual) {
			t.Errorf("%q: %v to %v, usually %v, %v", said, low, high, usualStrength(low, high), ok)
		}
	}
}

func TestTidyTitleKeepsWhatALoraIsFor(t *testing.T) {
	t.Parallel()
	for title, want := range map[string]string{
		"Harbour Fog (MLP r12)":         "Harbour Fog",
		"Harbour Fog — SDXL Image (6K)": "Harbour Fog",
		"[SDXL] Harbour Fog | Painter":  "Harbour Fog",
		"Blue-Hour Harbour":             "Blue-Hour Harbour",
		"(Fog)":                         "(Fog)",
	} {
		if got := tidyTitle(title); got != want {
			t.Errorf("%q: %q, want %q", title, got, want)
		}
	}
}

// Each role a record may have is explained to the text model that suggests one.
func TestTheTextModelIsToldWhatEachRoleIs(t *testing.T) {
	t.Parallel()
	var asked string
	s := New(core.New(plugin.Services{Assistant: &choosing.Assistant{Model: "cloud/writer",
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked = messages[0].Content
			return `{}`, nil
		}}}))
	if _, err := s.asker().Suggest(t.Context(), writer.LoRA{ID: "ink", Roles: roles()}, false); err != nil {
		t.Fatal(err)
	}
	for _, role := range loras.Roles {
		if !regexp.MustCompile(`[ ;]` + string(role) + ` for \w`).MatchString(asked) {
			t.Errorf("nothing says what %s is: %s", role, asked)
		}
	}
}

// Trigger words and tags are tidied without repeats, whoever gives them: a file's source or the text model.
func TestWordsAreKeptOnce(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "header"):
			io.WriteString(w, `{}`)
		case strings.Contains(r.URL.Path, "models"):
			io.WriteString(w, `{"data":[]}`)
		default:
			io.WriteString(w, `{"files":[{"directory":"loras","name":"bare.safetensors"},{"directory":"loras","name":"tagged.safetensors","metadata":{"studio":{"source":"https://civitai.com/models/42","tags":["Fog","fog "," sea"]}}}]}`)
		}
	}))
	defer upstream.Close()
	s := New(core.New(plugin.Services{Store: librarytest.Store(t), Agent: agent.NewClient(upstream.URL, ""), Radiance: radiance.New(upstream.URL, ""),
		Assistant: &choosing.Assistant{Model: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
			return `{"triggers":["harbour ink","Harbour Ink"],"tags":["ink"," harbour ","INK"]}`, nil
		}}}))
	for id, want := range map[string]string{"bare": `["ink","harbour"]`, "tagged": `["Fog","sea"]`} {
		got, err := s.FillRecord(t.Context(), records.Entry{Kind: "loras", ID: id, Name: id, Data: json.RawMessage(`{}`)}, false)
		var data struct{ Triggers, Tags json.RawMessage }
		if err := cmp.Or(err, json.Unmarshal(got.Entry.Data, &data)); err != nil {
			t.Fatal(err)
		}
		if string(data.Triggers) != `["harbour ink"]` || string(data.Tags) != want {
			t.Errorf("%s has triggers %s and tags %s, want %s", id, data.Triggers, data.Tags, want)
		}
	}
}
