package library

import (
	"database/sql"
	"encoding/json"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Every Animate template asks for something to happen from the first frame, at real speed, to a
// changed ending, in both its wordings. One whose own direction isn't brisk leaves the energy to the picture.
func TestAnimateTemplatesKeepClipsMoving(t *testing.T) {
	t.Parallel()
	brisk := []string{"chain-reaction", "chase", "lights-change", "mishap", "action", "storm", "swing-throw", "twist", "crash-zoom", "whip-pan", "fpv-drone",
		"dolly-zoom", "argument", "dare", "dance-trend", "objects-alive", "stop-motion"}
	for _, s := range systemTemplates {
		if s.Kind != "animate" {
			continue
		}
		if s.Modifier {
			continue
		}
		for _, want := range []string{"first frame", "real-time speed"} {
			if !strings.Contains(s.Instruction, want) {
				t.Errorf("%s doesn't ask for %q: %s", s.ID, want, s.Instruction)
			}
		}
		if !s.open && strings.Contains(s.Instruction, "the picture's own energy") == slices.Contains(brisk, strings.TrimPrefix(s.ID, "animate:")) {
			t.Errorf("%s sets the wrong energy: %s", s.ID, s.Instruction)
		}
		if !regexp.MustCompile(`visibly different from the opening|what the action changed|End with something`).MatchString(s.Instruction) {
			t.Errorf("%s has no changed ending: %s", s.ID, s.Instruction)
		}
		if !strings.Contains(s.Video, "real-time speed") {
			t.Errorf("%s has no speed in its fallback: %s", s.ID, s.Video)
		}
		// A brisk one is never drawn a quiet plan, and any other may be drawn either.
		quiet, bold := false, false
		rng := rand.New(rand.NewPCG(1, 2))
		var plans []motion.Plan
		for range 40 {
			drawn := motion.Brief{Seconds: 5, Theme: s.Instruction, Opening: &store.Media{Kind: "image"}}
			drawn.Direct(plans, rng)
			plans = append([]motion.Plan{*drawn.Plan}, plans...)
			quiet, bold = quiet || strings.HasPrefix(drawn.Plan.Energy, "calm:"), bold || strings.HasPrefix(drawn.Plan.Energy, "high:")
		}
		if !s.open && (!bold || quiet == slices.Contains(brisk, strings.TrimPrefix(s.ID, "animate:"))) {
			t.Errorf("%s was drawn quiet %v and bold %v plans", s.ID, quiet, bold)
		}
		// The template's own words mustn't switch on what only a request may ask for.
		b := motion.Brief{Model: "M", Audio: true, Seconds: 8, Theme: s.Instruction, Opening: &store.Media{Kind: "image"}}
		got := b.Instruction()
		for rule, lifted := range map[string][]string{
			"one continuous take.":          nil,
			"Let nothing impossible happen": {"animate:dolly-zoom", "animate:objects-alive", "animate:stop-motion"},
			"not addressed to the camera":   {"animate:street-interview", "animate:to-camera"},
			"not on the camera":             {"animate:dance-trend", "animate:outfit-reveal", "animate:street-interview", "animate:to-camera"},
			"real-time 1x speed":            nil,
		} {
			if strings.Contains(got, rule) == slices.Contains(lifted, s.ID) {
				t.Errorf("%s has the wrong rule %q", s.ID, rule)
			}
		}
	}
}

// Each model reads the guide of its own family, whichever way Studio learns the family, and none
// reads another's.
func TestEachModelReadsItsOwnFamilysGuide(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), templateStore(t)
	families := []string{"flux", "flux2", "krea2", "qwen_image", "chroma", "z_image", "sdxl", "illustrious", "pony",
		"minimax_h3", "minimax_h3_image", "wan", "ltx2", "grok-imagine", "gpt-image", "sora"}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, family := range families {
			data, _ := json.Marshal(guide{Instruction: "Guide of " + family})
			if _, err := save(ctx, tx, Entry{Kind: "guides", ID: family, Name: family, Data: data}, 0); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var models []radiance.Model
	for _, family := range families[:13] {
		m := radiance.Model{ID: family + "-model-8step"}
		m.Metadata.FamilyName = family
		models = append(models, m)
	}
	fast := radiance.Model{ID: "fasth3-iq8r"}
	fast.Metadata.FamilyName = motion.H3Family
	pool := radiance.Model{ID: "klein-pool", Virtual: true, Pool: []string{"klein-a"}}
	pool.Metadata.FamilyName = "flux2"
	models = append(models, fast, pool, radiance.Model{ID: "klein-a"}, radiance.Model{ID: "wan-pool", Virtual: true, Pool: []string{"wan-model-8step"}},
		radiance.Model{ID: "sora-local"})
	want := map[string]string{"fasth3-iq8r": "minimax_h3", "klein-pool": "flux2", "klein-a": "flux2", "wan-pool": "wan",
		"grok-imagine-image-2.0": "grok-imagine", "grok-imagine-video-1.5": "grok-imagine",
		"gpt-image-1": "gpt-image", "cloud/openai/gpt-image-1": "gpt-image", "sora-2": "sora",
		// A model Radiance lists without a family never borrows one from its name.
		"sora-local": "", "unheard-of": ""}
	for _, family := range families[:13] {
		want[family+"-model-8step"] = family
	}
	for model, family := range want {
		got, err := GuideTexts(ctx, db, store.Account{}, radiance.Kin(models, model))
		if err != nil || family == "" && len(got) != 0 || family != "" && !slices.Equal(got, []string{"Guide of " + family}) {
			t.Errorf("%s reads %q, %v; want %q", model, got, err, family)
		}
	}
}
