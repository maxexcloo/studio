package capability_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestPatchKeepsToWhatTheCardBounds(t *testing.T) {
	t.Parallel()
	video := capability.Set{Kind: "video", Samplers: []string{"euler"}, Schedulers: []string{"normal", "beta_57"}}
	for reply, want := range map[string]string{
		`{"seed":7,"sampler":"euler","prompt":"a gum tree"}`: `map[prompt:"a gum tree" sampler:"euler" seed:7] []`,
		`{"scheduler":"beta_57"}`:                            `map[scheduler:"beta_57"] []`,
		`{"scheduler":"karras"}`:                             `map[] [scheduler]`,
		`{"seed":18446744073709551615}`:                      `map[seed:18446744073709551615] []`,
		`{"seed":-1}`:                                        `map[seed:-1] []`,
		`{"seed":-2}`:                                        `map[] [seed]`,
		`{"seed":2.5}`:                                       `map[] [seed]`,
		`{"seed":"7"}`:                                       `map[] [seed]`,
		`{"seed":null}`:                                      `map[] [seed]`,
		`{"seed":1e3}`:                                       `map[] [seed]`,
		`{"prompt":null}`:                                    `map[] [prompt]`,
		`{"sampler":"ddim","n":2,"size":"512x512","num_inference_steps":20,"seconds":8}`: `map[] [n num_inference_steps sampler seconds size]`,
	} {
		var settings map[string]json.RawMessage
		if err := json.Unmarshal([]byte(reply), &settings); err != nil {
			t.Fatal(err)
		}
		valid, ignored := video.Patch(settings)
		got := map[string]string{}
		for key, value := range valid {
			got[key] = string(value)
		}
		if fmt.Sprint(got, " ", ignored) != want {
			t.Errorf("%s: got %v %v, want %s", reply, got, ignored, want)
		}
	}
}

func TestVideoStartSlotFollowsTheCard(t *testing.T) {
	t.Parallel()
	for card, want := range map[string]int{
		`{"video_generation":true}`:                                                  0,
		`{"video_generation":true,"video_image_cond":true}`:                          1,
		`{"video_generation":true,"video_image_cond":false}`:                         0,
		`{"video_generation":true,"video_keyframes":true}`:                           1,
		`{"video_generation":true,"video_keyframes":false,"video_max_ref_images":2}`: 0,
	} {
		var model radiance.Model
		if err := json.Unmarshal([]byte(card), &model.Capabilities); err != nil {
			t.Fatal(err)
		}
		if got := capability.ModelCapabilities(model).References; got != want {
			t.Errorf("%s: %d start slots, want %d", card, got, want)
		}
	}
}

func TestLoRAsFollowTheCardsAdapterBases(t *testing.T) {
	t.Parallel()
	for card, want := range map[string]bool{
		`{"image_generation":true}`:               true,
		`{"image_generation":true,"loras":true}`:  true,
		`{"image_generation":true,"loras":false}`: false,
		`{"video_generation":true,"loras":false}`: false,
	} {
		var model radiance.Model
		if err := json.Unmarshal([]byte(card), &model.Capabilities); err != nil {
			t.Fatal(err)
		}
		model.Metadata.LoRABaseModels = []string{"Krea 2"}
		if got := capability.ModelCapabilities(model).LoRAs; got != want {
			t.Errorf("%s: LoRAs %v, want %v", card, got, want)
		}
		// A card that names no adapter bases takes none, whatever else it says.
		model.Metadata.LoRABaseModels = nil
		if capability.ModelCapabilities(model).LoRAs {
			t.Errorf("%s without adapter bases offers LoRAs", card)
		}
	}
}

func TestTierReadsTheCardUnlessLibrarySetsSteps(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		card  capability.Set
		steps int
		want  string
	}{
		{capability.Set{}, 0, "standard"},
		{capability.Set{FixedSteps: 4}, 0, "turbo"},
		{capability.Set{DefaultSteps: 8}, 0, "fast"},
		{capability.Set{DefaultSteps: 30}, 0, "quality"},
		{capability.Set{DefaultSteps: 30}, 4, "turbo"},
	} {
		if got := c.card.Tier(c.steps); got != c.want {
			t.Errorf("%+v with %d steps: %s, want %s", c.card, c.steps, got, c.want)
		}
	}
}

// One Speed for everything that reads it: the Library's, else the card's, else the step count's.
func TestSpeedIsTheRecordsThenTheCardsThenTheSteps(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		card   string
		steps  int
		record string
		speed  string
		tier   string
	}{
		"few steps":                       {`{"capabilities":{"image_generation":true,"image_default_steps":8}}`, 0, "", "fast", "fast"},
		"many steps":                      {`{"capabilities":{"image_generation":true,"image_default_steps":30}}`, 0, "", "quality", "quality"},
		"no steps":                        {`{"capabilities":{"video_generation":true}}`, 0, "", "quality", "standard"},
		"the Library's steps":             {`{"capabilities":{"image_generation":true,"image_default_steps":30}}`, 4, "", "fast", "turbo"},
		"a slow card of few steps":        {`{"metadata":{"speed":"quality"},"capabilities":{"image_generation":true,"image_default_steps":10}}`, 0, "", "quality", "standard"},
		"a fast card of many steps":       {`{"metadata":{"speed":"fast"},"capabilities":{"image_generation":true,"image_default_steps":25}}`, 0, "", "fast", "fast"},
		"the Library over the card":       {`{"metadata":{"speed":"fast"},"capabilities":{"image_generation":true,"image_default_steps":8}}`, 0, "quality", "quality", "standard"},
		"a card with a word Studio lacks": {`{"metadata":{"speed":"rapid"},"capabilities":{"image_generation":true,"image_default_steps":8}}`, 0, "", "fast", "fast"},
		"a text model":                    {`{"metadata":{"speed":"fast"},"capabilities":{"chat":true}}`, 0, "fast", "", "standard"},
	} {
		var m radiance.Model
		if err := json.Unmarshal([]byte(c.card), &m); err != nil {
			t.Fatal(err)
		}
		got := capability.ModelCapabilities(m).WithLibrary(m, 0, c.steps, "", c.record)
		if got.Speed != c.speed || got.Tier(0) != c.tier {
			t.Errorf("%s: %q ranked %s, want %q ranked %s", name, got.Speed, got.Tier(0), c.speed, c.tier)
		}
	}
	for tier, want := range map[string]string{"turbo": "fast", "fast": "fast", "standard": "quality", "quality": "quality", "rapid": "", "": ""} {
		if got := capability.SpeedOf(tier); got != want {
			t.Errorf("%s is %q, want %q", tier, got, want)
		}
	}
}

func TestDefaultsAreWhatRadianceFillsIn(t *testing.T) {
	t.Parallel()
	var m radiance.Model
	card := `{"id":"turbo","request_defaults":{"num_inference_steps":8,"guidance_scale":1.0,"size":"1024x1024",
		"loras":[{"name":"four-step","weight":1}]},
		"capabilities":{"image_generation":true,"image_default_steps":50,"image_default_guidance":3.0,
		"image_recommended_steps":[4,8],"image_recommended_guidance":[1,1],"max_lora_rank":64}}`
	if err := json.Unmarshal([]byte(card), &m); err != nil {
		t.Fatal(err)
	}
	c := capability.ModelCapabilities(m)
	got := fmt.Sprintln(c.DefaultSteps, c.Guidance, c.StepRange, c.GuidanceRange, c.LoRARank, c.DefaultLoRAs, c.Tier(0))
	if want := "8 1 [4 8] [1 1] 64 [four-step] fast\n"; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
	// Without request_defaults the card's own defaults stand.
	m.RequestDefaults = nil
	if c := capability.ModelCapabilities(m); c.DefaultSteps != 50 || c.Guidance != 3 {
		t.Errorf("without request_defaults: %d steps, guidance %g", c.DefaultSteps, c.Guidance)
	}

	// A video model's request_defaults sampler and scheduler lead their lists so Studio treats them as defaults.
	var v radiance.Model
	videoCard := `{"id":"h3","request_defaults":{"num_inference_steps":28,"sampler":"res_multistep","scheduler":"beta"},
		"capabilities":{"video_generation":true,"video_default_steps":50,"video_samplers":["euler","res_multistep"],"video_schedulers":["normal","simple","beta"]}}`
	if err := json.Unmarshal([]byte(videoCard), &v); err != nil {
		t.Fatal(err)
	}
	if vc := capability.ModelCapabilities(v); vc.DefaultSteps != 28 || fmt.Sprint(vc.Samplers, vc.Schedulers) != "[res_multistep euler] [beta normal simple]" {
		t.Errorf("video defaults: steps=%d samplers=%v schedulers=%v", vc.DefaultSteps, vc.Samplers, vc.Schedulers)
	}
}

func TestALibrarySizeWinsOverTheCards(t *testing.T) {
	t.Parallel()
	var m radiance.Model
	m.Capabilities.Image = true
	m.Capabilities.ImageDefaultSize = "1536x1024"
	card := capability.ModelCapabilities(m)
	if got := card.WithLibrary(m, 0, 0, "", "").DefaultSize; got != "1536x1024" {
		t.Errorf("without a record, default size %q, want the card's", got)
	}
	if got := card.WithLibrary(m, 0, 0, "1024x1024", "").DefaultSize; got != "1024x1024" {
		t.Errorf("with a record, default size %q, want the record's", got)
	}
}

func TestAVoiceTakesAnyNameUnlessTheCardListsThem(t *testing.T) {
	t.Parallel()
	for card, want := range map[string]bool{
		`{"audio_generation":true,"audio_kind":"speech","audio_voice":true}`:                                                  true,
		`{"audio_generation":true,"audio_kind":"speech","audio_voice":true,"audio_voices":[],"audio_voice_free":true}`:        true,
		`{"audio_generation":true,"audio_kind":"speech","audio_voice":true,"audio_voices":["Wren"],"audio_voice_free":false}`: false,
		`{"audio_generation":true,"audio_kind":"music","audio_voice":false}`:                                                  false,
	} {
		var m radiance.Model
		if err := json.Unmarshal([]byte(`{"id":"voice","capabilities":`+card+`}`), &m); err != nil {
			t.Fatal(err)
		}
		if got := capability.ModelCapabilities(m); got.Kind != "audio" || got.VoiceFree != want {
			t.Errorf("%s: got %+v, want any name %v", card, got, want)
		}
	}
}

func TestAnAudioModelClonesAsManyVoicesAsItsCardSays(t *testing.T) {
	t.Parallel()
	for card, want := range map[string]int{
		`{"audio_generation":true,"audio_kind":"speech","audio_max_references":1}`: 1,
		`{"audio_generation":true,"audio_kind":"music","audio_max_references":0}`:  0,
		`{"audio_generation":true,"audio_kind":"speech"}`:                          0,
	} {
		var m radiance.Model
		if err := json.Unmarshal([]byte(`{"id":"voice","capabilities":`+card+`}`), &m); err != nil {
			t.Fatal(err)
		}
		if got := capability.ModelCapabilities(m).AudioReferences; got != want {
			t.Errorf("%s: takes %d references, want %d", card, got, want)
		}
	}
}
