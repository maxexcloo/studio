package taste_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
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
