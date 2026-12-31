package compare

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func values(raw ...string) []json.RawMessage {
	var out []json.RawMessage
	for _, r := range raw {
		out = append(out, json.RawMessage(r))
	}
	return out
}

func TestOnlyTheAxisDiffers(t *testing.T) {
	seed := provenance.Seed(7)
	base := func() variantInput {
		return variantInput{Kind: "image", Provider: provenance.ProviderRadiance, Model: "a", Settings: jobs.JobInput{Prompt: "gum",
			Settings: provenance.Settings{Seed: &seed, Size: "1024x1024", LoRAs: []provenance.LoRA{{Name: "ink", Strength: 1}}}}}
	}
	for axis, c := range map[string]struct {
		vary   variation
		labels []string
		// second is the change the second value makes to the base.
		second func(*variantInput)
	}{
		"seed": {variation{Values: values("7", "18446744073709551615")}, []string{"Seed 7", "Seed 18446744073709551615"}, func(v *variantInput) {
			largest := ^provenance.Seed(0)
			v.Settings.Seed = &largest
		}},
		"prompt": {variation{Values: values(`"gum"`, `"wattle"`)}, []string{"Prompt 1", "Prompt 2"}, func(v *variantInput) { v.Settings.Prompt = "wattle" }},
		"size":   {variation{Values: values(`"1024x1024"`, `"832x1216"`)}, []string{"1024x1024", "832x1216"}, func(v *variantInput) { v.Settings.Size = "832x1216" }},
		"model": {variation{Values: values(`"a"`, `"cloud-b"`)}, []string{"a", "cloud-b"}, func(v *variantInput) {
			v.Model, v.Provider, v.Settings.LoRAs = "cloud-b", provenance.ProviderCloud, nil
		}},
		"strength": {variation{LoRA: "ink", Values: values("1", "-0.5")}, []string{"ink 1", "ink -0.5"}, func(v *variantInput) { v.Settings.LoRAs[0].Strength = -0.5 }},
	} {
		c.vary.Axis, c.vary.Base = axis, base()
		got, err := c.vary.variants(provides)
		if err != nil || len(got) != 2 {
			t.Errorf("%s: %+v, %v", axis, got, err)
			continue
		}
		want := []variantInput{base(), base()}
		c.second(&want[1])
		want[0].Label, want[1].Label = c.labels[0], c.labels[1]
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v, want %+v", axis, got, want)
		}
		if !reflect.DeepEqual(c.vary.Base, base()) {
			t.Errorf("%s changed its base to %+v", axis, c.vary.Base)
		}
	}
}

func TestVariantsWithoutASeedShareOne(t *testing.T) {
	got, err := variation{Axis: "size", Values: values(`"1x1"`, `"2x2"`)}.variants(provides)
	if err != nil {
		t.Fatal(err)
	}
	if a, b := got[0].Settings.Seed, got[1].Settings.Seed; a == nil || b == nil || *a != *b {
		t.Errorf("seeds %v and %v", a, b)
	}
}

func TestAStrengthAddsALoRATheBaseLacks(t *testing.T) {
	got := withStrength([]provenance.LoRA{{Name: "ink", Strength: 1}}, "wash", 0.5)
	if want := []provenance.LoRA{{Name: "ink", Strength: 1}, {Name: "wash", Strength: 0.5}}; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
}

func TestValuesTheAxisCannotTakeAreRefused(t *testing.T) {
	for name, v := range map[string]variation{
		"one value":         {Axis: "seed", Values: values("7")},
		"no such axis":      {Axis: "steps", Values: values("7", "8")},
		"a seed below zero": {Axis: "seed", Values: values("7", "-1")},
		"a blank prompt":    {Axis: "prompt", Values: values(`"gum"`, `" "`)},
		"too long a prompt": {Axis: "prompt", Values: values(`"gum"`, `"`+strings.Repeat("a", 16385)+`"`)},
		"no size":           {Axis: "size", Values: values(`"1x1"`, `""`)},
		"a blank size":      {Axis: "size", Values: values(`"1x1"`, `" "`)},
		"a blank model":     {Axis: "model", Values: values(`"a"`, `" "`)},
		"no LoRA":           {Axis: "strength", Values: values("0", "1")},
		"a blank LoRA":      {Axis: "strength", LoRA: " ", Values: values("0", "1")},
		"too strong":        {Axis: "strength", LoRA: "ink", Values: values("0", "17")},
	} {
		if got, err := v.variants(provides); err != errInput {
			t.Errorf("%s: %d variants, %v", name, len(got), err)
		}
	}
}

// Only what is compared differs, so every side takes the same option of a wildcard.
func TestEverySideTakesTheSameWildcards(t *testing.T) {
	const wild = "a {red|blue|green|gold|pink|grey} gum"
	in := runInput{Prompt: wild, Variants: []variantInput{{Settings: jobs.JobInput{Prompt: wild}}, {}}, Matrix: &matrix{Prompts: []string{wild, "wattle"}},
		Vary: &variation{Axis: "prompt", Base: variantInput{Settings: jobs.JobInput{Prompt: wild}}, Values: values(`"`+wild+`"`, `"wattle"`)}}
	in.resolveWildcards()
	quoted, _ := json.Marshal(in.Prompt)
	if strings.Contains(in.Prompt, "{") || in.Variants[0].Settings.Prompt != in.Prompt || in.Variants[1].Settings.Prompt != "" ||
		!slices.Equal(in.Matrix.Prompts, []string{in.Prompt, "wattle"}) || in.Vary.Base.Settings.Prompt != in.Prompt ||
		!reflect.DeepEqual(in.Vary.Values, values(string(quoted), `"wattle"`)) {
		t.Errorf("%+v, %+v, %+v", in, in.Matrix, in.Vary)
	}
}

func TestVariantLettersReadBack(t *testing.T) {
	for i, want := range map[int]string{0: "A", 25: "Z", 26: "AA", 51: "AZ", 52: "BA", 701: "ZZ", 702: "AAA"} {
		if got := variantLetter(i); got != want {
			t.Errorf("variant %d is %s, want %s", i, got, want)
		}
		if got, ok := parseVariantLetter(" " + strings.ToLower(want)); !ok || got != i {
			t.Errorf("%s is variant %d, %v", want, got, ok)
		}
	}
	for _, raw := range []string{"", " ", "1", "A1", "é"} {
		if got, ok := parseVariantLetter(raw); ok {
			t.Errorf("%q is variant %d", raw, got)
		}
	}
}
