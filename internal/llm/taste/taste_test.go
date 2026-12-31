package taste_test

import (
	"fmt"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/taste"
)

func TestOrientationSquaresWithinATenth(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		width, height float64
		want          string
	}{{1024, 1024, "square"}, {1100, 1000, "square"}, {900, 1000, "square"}, {1120, 1000, "landscape"}, {1344, 768, "landscape"},
		{880, 1000, "portrait"}, {832, 1248, "portrait"}, {0, 768, ""}} {
		if got := taste.Orientation(c.width, c.height); got != c.want {
			t.Errorf("Orientation(%v, %v) = %q, want %q", c.width, c.height, got, c.want)
		}
	}
}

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

// The several things a person's own words name reach a writer a few at a time, and one alone as it is.
func TestTheirOwnWordsAreDrawnByPart(t *testing.T) {
	t.Parallel()
	for text, want := range map[string][]string{
		"Quiet pictures": {"Quiet pictures"},
		"Fog. Long shadows; old boats\nwet stone": {"Fog", "Long shadows", "old boats", "wet stone"},
		"fog, long shadows, and old boats":        {"fog", "long shadows", "old boats"},
		"Boats at rest, never at sea.":            {"Boats at rest, never at sea"},
		"":                                        nil,
	} {
		if got := (taste.Side{Text: text}).Parts(); !slices.Equal(got, want) {
			t.Errorf("%q names %q, want %q", text, got, want)
		}
	}
	rng := rand.New(rand.NewPCG(1, 2))
	drawn := taste.Steering{Likes: taste.Side{Text: "fog; long shadows; old boats; wet stone"}}.Sampled(rng, 12).Likes
	if got := drawn.Parts(); len(got) != 2 {
		t.Errorf("a writer was given %q", got)
	}
	if got := (taste.Steering{Likes: taste.Side{Text: "Quiet pictures."}}).Sampled(rng, 12).Likes.Text; got != "Quiet pictures." {
		t.Errorf("one like alone was given as %q", got)
	}
	always := taste.Steering{Always: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "fog", Always: true}, {Kind: "words", ID: "linen", Always: true}}}}
	if got := always.Without([]string{"Fog"}).Always.Phrases(); !slices.Equal(got, []string{"linen"}) || len(always.Always.Refs) != 2 {
		t.Errorf("without fog they always want %q", got)
	}
}

// No theme or request Studio learnt reaches most writers, each has its turn, and a direct edit hears of none.
func TestWhatStudioLearntIsDrawnByHalf(t *testing.T) {
	t.Parallel()
	steering := taste.Steering{On: true, Dislikes: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats"}}}}
	for i := range 10 {
		steering.Themes = append(steering.Themes, taste.Theme{Name: fmt.Sprint("liked", i)})
		steering.Asks = append(steering.Asks, fmt.Sprint("asked", i))
	}
	for i := range 4 {
		steering.Away = append(steering.Away, taste.Theme{Name: fmt.Sprint("away", i)})
	}
	const draws = 400
	rng, seen := rand.New(rand.NewPCG(1, 2)), map[string]int{}
	for range draws {
		text := strings.Join(steering.Sampled(rng, 12).Lines(), "\n")
		if !strings.Contains(text, "Less of: hats") {
			t.Fatalf("what they said they dislike was left out: %s", text)
		}
		for _, name := range regexp.MustCompile(`(?:liked|asked|away)\d`).FindAllString(text, -1) {
			seen[name]++
		}
	}
	if len(seen) != 24 {
		t.Errorf("%d of 24 had a turn", len(seen))
	}
	for name, times := range seen {
		if times > draws*6/10 {
			t.Errorf("%s reached %d of %d writers", name, times, draws)
		}
	}
	if lines := steering.Limits().Lines(); !slices.Equal(lines, []string{"Less of: hats"}) {
		t.Errorf("a direct edit is told %q", lines)
	}
}
