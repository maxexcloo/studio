package compare

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// provides says where a model runs, as the queue does.
func provides(kind, model string) provenance.Provider {
	if strings.HasPrefix(model, "cloud-") {
		return provenance.ProviderCloud
	}
	return provenance.ProviderRadiance
}

// cells writes each variant as its prompt, model and seed.
func cells(variants []variantInput) []string {
	var out []string
	for _, v := range variants {
		out = append(out, fmt.Sprintf("%s %s %d", v.Settings.Prompt, v.Model, *v.Settings.Seed))
	}
	return out
}

func TestAMatrixRunsEveryPromptOnEveryModelOnTheSameSeeds(t *testing.T) {
	seed := provenance.Seed(7)
	base := variantInput{Label: "Base", Model: "a", Settings: jobs.JobInput{Settings: provenance.Settings{Seed: &seed, LoRAs: []provenance.LoRA{{Name: "ink", Strength: 1}}}}}
	m := matrix{Base: base, Prompts: []string{"gum", "wattle"}, Models: []string{"a", "cloud-b"}, Count: 2}
	got, first, err := m.variants(provides)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"gum a 7", "gum cloud-b 7", "wattle a 7", "wattle cloud-b 7", "gum a 8", "gum cloud-b 8", "wattle a 8", "wattle cloud-b 8"}; !reflect.DeepEqual(cells(got), want) || first != len(want) {
		t.Fatalf("the first %d of %q", first, cells(got))
	}
	for _, v := range got {
		if v.Label != "" || v.Kind != "image" || v.Provider != provides(v.Kind, v.Model) || *v.Settings.Count != 1 {
			t.Errorf("a cell is %+v", v)
		}
		// A LoRA fits only the base model's family.
		if (len(v.Settings.LoRAs) == 1) != (v.Model == "a") {
			t.Errorf("%s runs with %v", v.Model, v.Settings.LoRAs)
		}
	}
}

func TestAMatrixWithoutASeedStillSharesOne(t *testing.T) {
	got, _, err := matrix{Prompts: []string{"gum"}, Models: []string{"a", "b"}, Count: 2}.variants(provides)
	if err != nil {
		t.Fatal(err)
	}
	if a, b, next := *got[0].Settings.Seed, *got[1].Settings.Seed, *got[2].Settings.Seed; a != b || next != a+1 {
		t.Errorf("seeds %d and %d, then %d", a, b, next)
	}
}

func TestAScoutMakesTwoImagesOnEachModelFirst(t *testing.T) {
	for _, c := range []struct{ prompts, count, first int }{{1, 1, 1}, {1, 2, 2}, {1, 5, 2}, {3, 1, 2}, {3, 4, 2}} {
		m := matrix{Prompts: slicesOf("gum", c.prompts), Models: []string{"a", "b", "c"}, Count: c.count, Scout: true}
		got, first, err := m.variants(provides)
		if err != nil || len(got) != c.prompts*c.count*3 || first != c.first*3 {
			t.Errorf("%d prompts, %d images: the first %d of %d, %v", c.prompts, c.count, first, len(got), err)
		}
	}
}

func slicesOf(s string, n int) []string { return strings.Fields(strings.Repeat(s+" ", n)) }

func TestAMatrixCountsNoSeedPastTheLargest(t *testing.T) {
	run := func(seed provenance.Seed) ([]variantInput, error) {
		m := matrix{Prompts: []string{"gum", "wattle"}, Models: []string{"a"}, Count: 2}
		m.Base.Settings.Seed = &seed
		got, _, err := m.variants(provides)
		return got, err
	}
	const largest = ^provenance.Seed(0)
	if got, err := run(largest); err != errInput {
		t.Errorf("a second image past the largest seed: %d variants, %v", len(got), err)
	}
	if got, err := run(largest - 1); err != nil || *got[3].Settings.Seed != largest {
		t.Errorf("up to the largest seed: %+v, %v", got, err)
	}
}

func TestAMatrixIsRefusedWithoutTwoImagesToCompare(t *testing.T) {
	for name, m := range map[string]matrix{
		"no prompt":         {Models: []string{"a", "b"}},
		"no model":          {Prompts: []string{"gum", "wattle"}},
		"one image":         {Prompts: []string{"gum"}, Models: []string{"a"}},
		"a negative count":  {Prompts: []string{"gum"}, Models: []string{"a", "b"}, Count: -1},
		"too many images":   {Prompts: []string{"gum"}, Models: []string{"a", "b"}, Count: settings.MaxImageCount + 1},
		"a blank prompt":    {Prompts: []string{"gum", " "}, Models: []string{"a"}},
		"too long a prompt": {Prompts: []string{strings.Repeat("a", 16385)}, Models: []string{"a", "b"}},
	} {
		if got, _, err := m.variants(provides); err != errInput {
			t.Errorf("%s: %d variants, %v", name, len(got), err)
		}
	}
}
