package taste

import (
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestMentionsMatchesWholeWords(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		text, phrase string
		want         bool
	}{{"A black cat sleeps", "cat", true}, {"category art", "cat", false}, {"a clownfish", "clown", false},
		{"Misty Forest, dawn", "misty forest", true}, {"neon-lit street", "neon", true}, {"x", "", false},
		// A mention that says to leave it out is no mention.
		{"a coat with no buttons", "button", false}, {"without shiny buttons", "button", false}, {"a jacket free of denim", "denim", false},
		{"a laundry-free room", "laundry", false}, {"denim-free wardrobe", "denim", false}, {"zero glasses in sight", "glasses", false},
		{"free from buttons", "buttons", false}, {"neither denim nor jeans", "jeans", false},
		{"never a laundromat", "laundromat", false}, {"not in denim", "denim", false}, {"no buttons, but denim everywhere", "denim", true},
		{"no hats, buttons on the coat", "button", true}, {"no hats with buttons", "button", true}, {"no buttons; buttons later", "button", true}} {
		if got := taste.Mentions(c.text, c.phrase); got != c.want {
			t.Errorf("Mentions(%q, %q) = %v", c.text, c.phrase, got)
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
	p := defaultPreferences()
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

func TestOnlyAdministratorsResetAnotherAccount(t *testing.T) {
	t.Parallel()
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/accounts/2/reset", nil)
	r.SetPathValue("id", "2")
	plugin.Handle((&service{}).resetOwner).Serve(w, r, accounts.Account{ID: 1, Role: accounts.User})
	if w.Code != http.StatusForbidden {
		t.Fatalf("an ordinary account reset another's taste: %d", w.Code)
	}
}

func TestLearntWordsLeaveOutTheMotionFormat(t *testing.T) {
	t.Parallel()
	prompt := h3.FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] Live-action, a fisherman mends a net. [Shot 2] At 00:03.000, the fisherman (S1) says: <d>[English] Tide's turning.</d>\n\noverall_soundscape: Gulls.\n\nnon_diegetic_music: N/A"
	liked, _ := traits([]sample{{prompt: prompt, weight: 1}}, defaultPreferences())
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

func TestLearntWordsAndAsksSkipNoise(t *testing.T) {
	t.Parallel()
	liked, _ := traits([]sample{{prompt: "A single full-length photograph, early light, long shot of a heron. Output resolution high, looks crisp.", weight: 1}}, defaultPreferences())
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
	if avoid, want := requested("no long shots, and give me long hair"); len(avoid) != 0 || !slices.Equal(want, []string{"long hair"}) {
		t.Errorf("noise alone should name nothing: %q %q", avoid, want)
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
	p := defaultPreferences()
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

func TestOnlyVisualAsksAreWritten(t *testing.T) {
	t.Parallel()
	for phrase, want := range map[string]bool{"varied": false, "varied looks": false, "extreme": false, "lora's": false, "tight though": false,
		"unique jewellery": true, "misty pine forest": true} {
		if got := (Ask{Phrase: phrase}).visual(); got != want {
			t.Errorf("%q visual = %v", phrase, got)
		}
	}
}

// Always marks only a liked word or tag, and Complete adds each one a prompt doesn't name.
func TestAlwaysWordsCompleteAPrompt(t *testing.T) {
	t.Parallel()
	var p Preferences
	likes := taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "film grain", Always: true}, {Kind: "models", ID: "alpha", Always: true}, {Kind: "words", ID: "dunes", Never: true}}}
	dislikes := taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "neon", Always: true, Never: true}}}
	if !(preferenceEdit{Likes: &likes, Dislikes: &dislikes}).apply(&p) {
		t.Fatal("the edit was refused")
	}
	want := []taste.Ref{{Kind: "words", ID: "film grain", Always: true}, {Kind: "models", ID: "alpha"}, {Kind: "words", ID: "dunes"}}
	if !slices.Equal(p.Likes.Refs, want) || !slices.Equal(p.Dislikes.Refs, []taste.Ref{{Kind: "words", ID: "neon", Never: true}}) {
		t.Fatalf("marks kept: likes %+v, dislikes %+v", p.Likes.Refs, p.Dislikes.Refs)
	}
	always, _ := p.Likes.Split()
	s := taste.Steering{Always: always}
	for prompt, want := range map[string]string{"a quiet street.": "a quiet street, film grain", "dunes with film grain": "dunes with film grain", "": "",
		"A street.\n\noverall_soundscape: Rain.\nnon_diegetic_music: N/A": "A street, film grain\n\noverall_soundscape: Rain.\nnon_diegetic_music: N/A",
		"A street.\nnon_diegetic_music: N/A":                              "A street, film grain\nnon_diegetic_music: N/A"} {
		if got := s.Complete(prompt); got != want {
			t.Errorf("Complete(%q) = %q, want %q", prompt, got, want)
		}
		if lacking := s.Lacking(prompt); prompt != "" && strings.Contains(lacking, `"film grain"`) != (prompt != want) {
			t.Errorf("Lacking(%q) = %q", prompt, lacking)
		}
	}
}

func TestOwnedHidesPluralAndCrossKindWordTagMatches(t *testing.T) {
	t.Parallel()
	p := Preferences{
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

// A model draws the word it reads, so a written prompt may not name one even as "denim-free".
func TestAWrittenPromptNamesWhatItCallsFree(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		text string
		want bool
	}{{"denim-free high-waisted beige trousers", true}, {"a denim free wardrobe", true}, {"denim trousers", true},
		{"high-waisted beige trousers", false}, {"a free spirit in a linen dress", false}, {"denims-inspired", true}, {"denimlike", false}} {
		if got := taste.Unwanted(c.text, []string{"denim"}) != ""; got != c.want {
			t.Errorf("%q is unwanted %v, want %v", c.text, got, c.want)
		}
	}
	// What the person wrote themselves stands.
	steering := taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "denim", Never: true}}}}
	if got := steering.Allowing("a denim-free outfit").Phrases(); len(got) != 0 {
		t.Errorf("the person's own word should stand: %q", got)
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
	liked, _ := traits(samples, defaultPreferences())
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
