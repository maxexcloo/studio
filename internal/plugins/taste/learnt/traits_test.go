package learnt

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
)

// A resolution holds what the gallery's Size filter lists under it: sizes by their long edge.
func TestResolutionIsTheGalleryBandOfTheLongEdge(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		width, height float64
		want          string
	}{{1024, 1024, "up-to-1k"}, {640, 640, "up-to-1k"}, {832, 480, "up-to-1k"}, {1344, 768, "1k-1.5k"}, {768, 1344, "1k-1.5k"},
		{1280, 720, "1k-1.5k"}, {1536, 1536, "1k-1.5k"}, {1920, 1080, "1.5k-2k"}, {2048, 2048, "1.5k-2k"}, {4096, 2304, "over-2k"}, {0, 1024, ""}} {
		if got := taste.Resolution(c.width, c.height); got != c.want {
			t.Errorf("Resolution(%v, %v) = %q, want %q", c.width, c.height, got, c.want)
		}
	}
	// A liked range steers every sample whose long edge it holds, image or clip.
	samples := []sample{{resolution: taste.Resolution(1344, 768), weight: 1}, {resolution: taste.Resolution(1280, 720), weight: 1}, {resolution: taste.Resolution(1024, 1024), weight: 1}}
	p := preferences.Defaults()
	p.Likes.Refs = []taste.Ref{{Kind: "resolutions", ID: "1k-1.5k"}}
	steer(samples, p, taste.Facts{})
	if samples[0].weight != 2 || samples[1].weight != 2 || samples[2].weight != 1 {
		t.Errorf("a liked range didn't steer the samples within it: %+v", samples)
	}
	if lines := strings.Join((taste.Steering{Likes: p.Likes}).Lines(), "\n"); !strings.Contains(lines, "Favorite resolutions: 1K–1.5K") {
		t.Errorf("writers should read a range by the gallery's name: %s", lines)
	}
}

func TestTraitsAreDetectedAndExclusive(t *testing.T) {
	t.Parallel()
	if got := (taste.Facts{}).ResultTraits("grok-imagine-image", nil); !slices.Equal(got, []string{"no-loras", "cloud", "censored"}) {
		t.Errorf("a cloud result without LoRAs read as %v", got)
	}
	if got := (taste.Facts{}).ResultTraits("flux", []string{"ink"}); !slices.Equal(got, []string{"loras", "local"}) {
		t.Errorf("a local result with LoRAs read as %v", got)
	}
	s := taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "local"}}}, Never: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "no-loras", Never: true}}}}
	if s.TraitLean("cloud") >= 1 || s.TraitLean("local") <= 1 || s.TraitLean("no-loras") != 0 || s.TraitLean("loras") <= 1 {
		t.Errorf("trait leanings wrong: cloud %v local %v no-loras %v loras %v", s.TraitLean("cloud"), s.TraitLean("local"), s.TraitLean("no-loras"), s.TraitLean("loras"))
	}
	// A liked trait steers the samples that have it.
	samples := []sample{{model: "flux", loras: []string{"ink"}, weight: 1}, {model: "flux", weight: 1}}
	p := preferences.Defaults()
	p.Likes.Refs = []taste.Ref{{Kind: "traits", ID: "loras"}}
	steer(samples, p, taste.Facts{})
	if samples[0].weight != 2 || samples[1].weight != 1 {
		t.Errorf("a liked trait didn't steer its samples: %+v", samples)
	}
}

// Families, roles and a model's own traits match through what Radiance's cards and the Library say.
func TestFamiliesRolesAndModelTraitsMatch(t *testing.T) {
	t.Parallel()
	facts := taste.Facts{Families: map[string]string{"flux-dev": "flux", "qwen-image": "qwen"},
		ModelTraits: map[string][]string{"flux-dev": {"uncensored", "slow"}, "qwen-image": {"censored", "fast"}},
		Role:        func(name string) string { return string(loras.RoleOf(name)) }}
	steered := func(likes []taste.Ref, dislikes ...taste.Ref) []float64 {
		samples := []sample{{model: "flux-dev", loras: []string{"anime style"}, weight: 1}, {model: "qwen-image", loras: []string{"heron"}, weight: 1},
			{model: "grok-imagine-image", weight: 1}}
		p := preferences.Defaults()
		p.Likes.Refs, p.Dislikes.Refs = likes, dislikes
		steer(samples, p, facts)
		return []float64{samples[0].weight, samples[1].weight, samples[2].weight}
	}
	for _, c := range []struct {
		name     string
		likes    []taste.Ref
		dislikes []taste.Ref
		want     []float64
	}{
		{"a liked family", []taste.Ref{{Kind: "families", ID: "flux"}}, nil, []float64{2, 1, 1}},
		{"the cloud models' family", []taste.Ref{{Kind: "families", ID: "grok-imagine"}}, nil, []float64{1, 1, 2}},
		{"a family never wanted", nil, []taste.Ref{{Kind: "families", ID: "qwen", Never: true}}, []float64{1, 0, 1}},
		{"a liked role", []taste.Ref{{Kind: "roles", ID: "style"}}, nil, []float64{2, 1, 1}},
		{"a disliked role", nil, []taste.Ref{{Kind: "roles", ID: "concept"}}, []float64{1, .25, 1}},
		{"liked uncensored models", []taste.Ref{{Kind: "traits", ID: "uncensored"}}, nil, []float64{2, 1, 1}},
		{"censored models never wanted", nil, []taste.Ref{{Kind: "traits", ID: "censored", Never: true}}, []float64{1, 0, 0}},
		{"liked fast models", []taste.Ref{{Kind: "traits", ID: "fast"}}, nil, []float64{1, 2, 1}},
		{"disliked slow models", nil, []taste.Ref{{Kind: "traits", ID: "slow"}}, []float64{.25, 1, 1}},
	} {
		if got := steered(c.likes, c.dislikes...); !slices.Equal(got, c.want) {
			t.Errorf("%s weighed the samples %v, want %v", c.name, got, c.want)
		}
	}

	// Dream leans to a model or LoRA by the same references.
	s := taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "families", ID: "flux"}, {Kind: "traits", ID: "fast"}, {Kind: "roles", ID: "style"}}},
		Never: taste.Side{Refs: []taste.Ref{{Kind: "roles", ID: "pose", Never: true}}}}
	if flux, qwen := s.ModelLean(facts, "flux-dev"), s.ModelLean(facts, "qwen-image"); flux != 1 || qwen != 2 {
		t.Errorf("a liked family on a slow model should lean 2 × ½ and a fast model 2: flux %v qwen %v", flux, qwen)
	}
	if style, pose, plain := s.LoRALean(facts, "anime style"), s.LoRALean(facts, "kneeling pose"), s.LoRALean(facts, "heron"); style != 2 || pose != 0 || plain != 1 {
		t.Errorf("LoRAs should lean by their roles: style %v pose %v concept %v", style, pose, plain)
	}
	never := taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "uncensored", Never: true}}}}
	if never.ModelLean(facts, "flux-dev") != 0 || never.ModelLean(facts, "qwen-image") == 0 {
		t.Error("uncensored models never wanted should rule out only them")
	}
	lines := strings.Join(s.Lines(), "\n")
	for _, want := range []string{"Favorite model families: flux", "Favorite LoRA roles: style", "Prefer results: From fast models", "Never use these LoRA roles: pose"} {
		if !strings.Contains(lines, want) {
			t.Errorf("writers lost %q:\n%s", want, lines)
		}
	}
}

func TestMarksSteerFromScores(t *testing.T) {
	t.Parallel()
	samples := []sample{
		{model: "alpha", loras: []string{"ink"}, shape: "portrait", weight: 1},
		{model: "alpha", loras: []string{"ink"}, shape: "portrait", weight: 1},
		{model: "beta", loras: []string{"oil"}, shape: "landscape", weight: 1},
		{model: "gamma", weight: -1},
	}
	p := preferences.Defaults()
	p.Likes.Refs = []taste.Ref{{Kind: "loras", ID: "oil"}, {Kind: "loras", ID: "chalk"}, {Kind: "models", ID: "gamma"}}
	p.Dislikes.Refs = []taste.Ref{{Kind: "shapes", ID: "portrait"}}
	liked, _ := traits(samples, p)
	score := map[string]float64{}
	for _, t := range liked {
		score[t.Kind+":"+t.Name] = t.Score
	}
	// A liked value scores its own (never below 0) plus its family's best; one never seen scores
	// that best; a disliked one keeps a quarter.
	want := map[string]float64{"loras:oil": 3, "loras:chalk": 2, "loras:ink": 2, "models:gamma": 2, "models:alpha": 2, "shapes:portrait": 0.5, "shapes:landscape": 1}
	for name, w := range want {
		if score[name] != w {
			t.Errorf("%s scored %v, want %v (%v)", name, score[name], w, score)
		}
	}

	steer(samples, p, taste.Facts{})
	if samples[0].weight != 0.25 || samples[2].weight != 2 || samples[3].weight != -1 {
		t.Fatalf("liked samples not steered as their likes and dislikes say, or a disliked one changed: %+v", samples)
	}

	// A model disliked as never teaches no liking at all, as an excluded subject does.
	never := []sample{{model: "alpha", weight: 1}, {prompt: "a lantern", weight: 1}, {model: "beta", weight: 1}}
	p.Dislikes.Refs = []taste.Ref{{Kind: "models", ID: "alpha", Never: true}, {Kind: "words", ID: "lantern", Never: true}}
	steer(never, p, taste.Facts{})
	if never[0].weight != 0 || never[1].weight != 0 || never[2].weight != 1 {
		t.Fatalf("never-marked dislikes still taught liking: %+v", never)
	}
}

func TestLearntWordsLeaveOutTheMotionFormat(t *testing.T) {
	t.Parallel()
	prompt := h3.FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, a fisherman mends a net. [Shot 2] At 00:03.000, the fisherman (S1) says: <d>[English] Tide's turning.</d>\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	liked, _ := traits([]sample{{prompt: prompt, weight: 1}}, preferences.Defaults())
	words := map[string]bool{}
	for _, t := range liked {
		words[t.Name] = true
	}
	for _, boilerplate := range []string{"target", "referenced", "picture", "multimodal", "soundscape", "diegetic", "english"} {
		if words[boilerplate] {
			t.Errorf("learnt %q from the motion format: %v", boilerplate, liked)
		}
	}
	if !words["fisherman"] || !words["gulls"] {
		t.Errorf("the description should still teach its words: %v", liked)
	}
}

func TestLearntWordsSkipNoise(t *testing.T) {
	t.Parallel()
	liked, _ := traits([]sample{{prompt: "A single full-length photograph, early light, long shot of a heron. Output resolution high, looks crisp.", weight: 1}}, preferences.Defaults())
	words := map[string]bool{}
	for _, t := range liked {
		words[t.Name] = true
	}
	for _, noisy := range []string{"single", "full", "photograph", "early", "long", "shot", "output", "resolution", "looks"} {
		if words[noisy] {
			t.Errorf("learnt the noise word %q: %v", noisy, liked)
		}
	}
	if !words["heron"] {
		t.Errorf("the subject should still teach: %v", liked)
	}
}

// What most prompts hold whatever the verdict, or only a few do, teaches nothing.
func TestLearntWordsScoreTheirLift(t *testing.T) {
	t.Parallel()
	var samples []sample
	for i := range 240 {
		item := sample{prompt: "lantern harbour", shape: "square", weight: 1}
		if i%2 == 1 {
			item = sample{prompt: "lantern desert", shape: "square", weight: -1}
		}
		if i < 4 {
			item.prompt += " curiosity"
		}
		samples = append(samples, item)
	}
	p := preferences.Defaults()
	liked, disliked := traits(samples, p)
	words := func(list []trait) (out []string) {
		for _, t := range list {
			if t.Kind == "words" {
				out = append(out, t.Name)
			}
		}
		return out
	}
	if l, d := words(liked), words(disliked); !slices.Equal(l, []string{"harbour"}) || !slices.Equal(d, []string{"desert"}) {
		t.Errorf("learnt %q and away from %q", l, d)
	}
	p.Likes.Refs = []taste.Ref{{Kind: "shapes", ID: "portrait"}}
	if !owned(p, trait{Name: "square", Kind: "shapes"}) {
		t.Error("a shape should not be learnt beside one they named")
	}
}

func TestOwnedHidesPluralAndCrossKindWordTagMatches(t *testing.T) {
	t.Parallel()
	p := preferences.Preferences{
		Likes:    taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "lanterns"}}},
		Dislikes: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats"}, {Kind: "tags", ID: "anime"}}},
	}
	for _, tr := range []trait{
		{Name: "lantern", Kind: "words"},
		{Name: "hat", Kind: "words"},
		{Name: "anime", Kind: "words"},
		{Name: "hats", Kind: "tags"},
	} {
		if !owned(p, tr) {
			t.Errorf("owned should match %+v against preferences", tr)
		}
	}
	if owned(p, trait{Name: "harbour", Kind: "words"}) {
		t.Error("owned should not match unrelated words")
	}
}

// A place or an activity is learnt as any other word is, and what writers are told of the learnt words
// is a fresh draw from more of them than the profile shows.
func TestPlacesAndActivitiesAreLearntAndDrawn(t *testing.T) {
	t.Parallel()
	var samples []sample
	for i := range 40 {
		item := sample{prompt: "dancing kitchen harbor", weight: 1}
		if i%2 == 1 {
			item = sample{prompt: "marble statue", weight: -1}
		}
		samples = append(samples, item)
	}
	liked, _ := traits(samples, preferences.Defaults())
	var words []string
	for _, l := range liked {
		words = append(words, l.Name)
	}
	if !slices.Equal(words, []string{"dancing", "harbor", "kitchen"}) {
		t.Errorf("learnt %q", words)
	}

	steering := taste.Steering{On: true}
	for i := range steeredLimits["words"] {
		steering.LearntWords = append(steering.LearntWords, fmt.Sprintf("word%02d", i))
	}
	rng, seen := rand.New(rand.NewPCG(1, 2)), map[string]bool{}
	for range 40 {
		drawn := steering.Sampled(rng, 12)
		if len(drawn.LearntWords) != 12 || !strings.Contains(strings.Join(drawn.Lines(), "\n"), "Likes "+strings.Join(drawn.LearntWords, ", ")+".") {
			t.Fatalf("a writer is told of %q: %q", drawn.LearntWords, drawn.Lines())
		}
		for _, word := range drawn.LearntWords {
			seen[word] = true
		}
	}
	if len(seen) != len(steering.LearntWords) {
		t.Errorf("40 draws reached %d of %d words", len(seen), len(steering.LearntWords))
	}
	if limits := steering.Limits(); len(limits.Lines()) != 0 {
		t.Errorf("a direct edit is told of learnt words: %q", limits.Lines())
	}
}

// traits is traitsWithin Taste's own limits.
func traits(samples []sample, p preferences.Preferences) (liked, disliked []trait) {
	return traitsWithin(samples, p, traitLimits)
}
